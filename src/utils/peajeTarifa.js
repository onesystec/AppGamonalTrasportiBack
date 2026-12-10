// Tarifario aproximado de peajes, aprendido de los mancatos que ya estan asignados a un servicio.
//
// Un mancato no dice por que peaje paso, pero el servicio si sabe por cuales pasa su ruta (GPS o circuito). Cuando un sentido (ida o vuelta) pasa por
// UN solo pago de caseta y tiene UN solo mancato, ese mancato es el precio real de ese pago: de ahi sale el promedio de cada tramo (par entrada ->
// salida). Con eso se arma, ademas, un precio por km (por concesionaria) y un promedio por barrera unica, para los tramos que todavia no se vieron.
// Cuando un tramo no se vio, se usa la tarifa por km oficial de la concesionaria (ver peajeTarifasOficiales.js) y, si no se la tiene, la de referencia.

import { TARIFAS_OFICIALES, TARIFA_REFERENCIA, tarifaDePago, eurPorKm } from "./peajeTarifasOficiales.js";

const round2 = (value) => Math.round(value * 100) / 100;

// Para pasar de distancia en linea recta a km de autopista.
const FACTOR_RECTA = 1.25;
// Para pasar de distancia en linea recta a km de autopista con las tarifas OFICIALES (calibrado con viajes reales: Milano-Parma, Milano-Bologna,
// Roma-Salerno dan entre 1,13 y 1,22).
const FACTOR_AUTOPISTA = 1.2;
// Un precio por km se acepta si lo respaldan al menos tantas observaciones; si no, se usa el general.
const MIN_OBS_OPERADOR = 3;
// Un tramo se prefiere sobre el precio por km si se vio al menos tantas veces.
const MIN_OBS_TRAMO = 2;
// Si no hay ni un dato (base vacia), esto es lo que se supone por pago.
export const EUR_POR_DEFECTO = 6;
const MIN_EUR_PAGO = 0.5;
// Un mancato que no cuadra con la caseta por la que pasa el servicio (cargado de mas, de otro viaje, o una multa) no debe ensenar el tarifario: una barrera
// unica o un portico cuesta pocos euros; un tramo entrada -> salida, como mucho unos 0,6 EUR/km (la mas cara, RAV, ronda 0,35).
const MAX_EUR_BARRERA = 40;
const MAX_EUR_KM = 0.6;
const MARGEN_EUR_TRAMO = 6;
const MAX_EUR_TRAMO_SIN_KM = 120;
// Una caseta suelta (sin pareja, o portico) de una concesionaria conocida se valora como un tramo de estos km a su tarifa por km.
const KM_CASETA_SUELTA = 30;
const MIN_EUR_CASETA_SUELTA = 1;

const costoPlausible = (pago, costo) => {
  if (!(costo > 0)) return false;
  if (pago.tp !== "E") return costo <= MAX_EUR_BARRERA;
  const km = kmDe(pago);
  return costo <= (km ? km * MAX_EUR_KM + MARGEN_EUR_TRAMO : MAX_EUR_TRAMO_SIN_KM);
};

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// Promedio sin los valores disparatados (mas de 3 veces la mediana: un aviso con recargos o de otro viaje no representa al tramo).
export const promedioRobusto = (values) => {
  if (!values.length) return null;
  const med = median(values);
  const kept = med > 0 ? values.filter((v) => v <= med * 3) : values;
  return kept.reduce((s, v) => s + v, 0) / kept.length;
};

export const haversineKm = (a, b) => {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};

const kmDe = (pago) => (pago.a && pago.b ? haversineKm(pago.a, pago.b) * FACTOR_RECTA : null);

const push = (map, key, value) => {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
};

const resumenValores = (values) => ({
  n: values.length,
  prom: round2(promedioRobusto(values)),
  mediana: round2(median(values)),
  min: round2(Math.min(...values)),
  max: round2(Math.max(...values)),
});

// observaciones: [{ pagos: [pago], costos: [numero] }]: un sentido de un servicio con los pagos por los que pasa y los mancatos que se le asignaron.
export const construirTarifario = (observaciones) => {
  const pares = new Map();
  const porKm = [];
  const porKmOp = new Map();
  const unicos = [];
  const unicosOp = new Map();
  const todos = [];
  let usadas = 0;
  let descartadas = 0;

  for (const { pagos, costos } of observaciones) {
    if (!pagos?.length || !costos?.length) continue;
    if (pagos.length === 1 && costos.length === 1) {
      const [pago] = pagos;
      const [costo] = costos;
      if (!costoPlausible(pago, costo)) {
        descartadas += 1;
        continue;
      }
      usadas += 1;
      if (!pares.has(pago.k)) pares.set(pago.k, { k: pago.k, tp: pago.tp, d: pago.d, h: pago.h ?? null, op: pago.op ?? null, vals: [] });
      pares.get(pago.k).vals.push(costo);
      const km = pago.tp === "E" ? kmDe(pago) : null;
      if (km && km > 1) {
        porKm.push(costo / km);
        if (pago.op) push(porKmOp, pago.op, costo / km);
      } else if (pago.tp !== "E") {
        unicos.push(costo);
        if (pago.op) push(unicosOp, pago.op, costo);
      }
    } else if (pagos.length === costos.length) {
      // Varios pagos y varios mancatos: no se sabe cual es cual, pero el promedio por pago sirve como dato general.
      const promedio = costos.reduce((s, c) => s + c, 0) / costos.length;
      if (promedio > MAX_EUR_BARRERA) {
        descartadas += 1;
        continue;
      }
      usadas += 1;
      todos.push(promedio);
    }
  }

  const opTable = (map, min) => Object.fromEntries([...map].filter(([, v]) => v.length >= min).map(([op, v]) => [op, { v: promedioRobusto(v), n: v.length }]));
  return {
    generadoAt: new Date().toISOString(),
    observaciones: observaciones.length,
    usadas,
    descartadas,
    pares: Object.fromEntries([...pares].map(([k, p]) => [k, { k, tp: p.tp, d: p.d, h: p.h, op: p.op, ...resumenValores(p.vals) }])),
    eurKm: { global: porKm.length ? { v: median(porKm), n: porKm.length } : null, ops: opTable(porKmOp, MIN_OBS_OPERADOR) },
    // Con menos observaciones que MIN_OBS_OPERADOR el promedio general no es confiable: mejor no usarlo.
    unico: { global: unicos.length >= MIN_OBS_OPERADOR ? { v: promedioRobusto(unicos), n: unicos.length } : null, ops: opTable(unicosOp, MIN_OBS_OPERADOR) },
    porPago: todos.length >= MIN_OBS_OPERADOR ? { v: promedioRobusto(todos), n: todos.length } : null,
  };
};

// Precio aproximado de un pago de caseta: { eur, base, n, ... } donde base dice de donde sale (de mas a menos confiable):
//   TRAMO       promedio de las veces que se vio ese mismo tramo (entrada -> salida) en avisos reales, n = cuantas veces
//   OFICIAL     km entre las dos casetas x tarifa por km de su concesionaria (documento oficial; ver peajeTarifasOficiales.js), segun la clase del vehiculo
//   FIJO        sistema abierto: tarifa fija por barrera de su concesionaria
//   KM          km x precio por km aprendido de los avisos de esa concesionaria (cuando no hay tarifa oficial cargada)
//   REFERENCIA  km x tarifa de Autostrade per l'Italia (concesionaria desconocida)
//   UNICO       promedio de las barreras unicas / porticos (de la concesionaria, o el general), solo si hay al menos MIN_OBS_OPERADOR datos
//   TIPICO      caseta suelta o portico de una concesionaria con tarifa por km: KM_CASETA_SUELTA km a esa tarifa
//   DEFECTO     no hay datos: un valor supuesto
export const precioPago = (pago, tarifario, clase = "A") => {
  const t = tarifario ?? { pares: {}, eurKm: { ops: {} }, unico: { ops: {} } };
  const par = t.pares?.[pago.k];
  if (par && par.n >= MIN_OBS_TRAMO) return { eur: par.prom, base: "TRAMO", n: par.n };

  // Sistemas abiertos (CAV, Napoli): tarifa fija por barrera, sin importar los km.
  const reconocida = tarifaDePago(pago);
  if (reconocida?.tarifa.fijo != null) {
    const kmRecta = pago.a && pago.b ? haversineKm(pago.a, pago.b) : null;
    const { fijo, fijoCorto } = reconocida.tarifa;
    const eur = fijoCorto != null && kmRecta != null && kmRecta < 20 ? fijoCorto : fijo;
    return { eur, base: "FIJO", n: 0, concesionaria: reconocida.tarifa.nombre, clase, verificado: reconocida.tarifa.verificado };
  }

  if (pago.tp === "E") {
    const kmRecta = pago.a && pago.b ? haversineKm(pago.a, pago.b) : null;
    if (kmRecta && kmRecta > 0.8) {
      const km = kmRecta * FACTOR_AUTOPISTA;
      const oficial = reconocida;
      if (oficial) {
        // Entrada de una concesionaria y salida de otra: el viaje cruza las dos redes, se usa el promedio de sus tarifas.
        const otra = pago.op2 ? tarifaDePago({ ...pago, op: pago.op2, a: pago.b }) : null;
        const rate = otra ? (eurPorKm(oficial, clase) + eurPorKm(otra, clase)) / 2 : eurPorKm(oficial, clase);
        return { eur: round2(Math.max(MIN_EUR_PAGO, km * rate)), base: "OFICIAL", n: 0, km: round2(km), eurKm: rate, concesionaria: oficial.tarifa.nombre, clase, verificado: oficial.tarifa.verificado };
      }
      const aprendido = pago.op && t.eurKm?.ops?.[pago.op];
      if (aprendido) return { eur: round2(Math.max(MIN_EUR_PAGO, kmRecta * FACTOR_RECTA * aprendido.v)), base: "KM", n: aprendido.n, km: round2(kmRecta * FACTOR_RECTA) };
      const ref = TARIFAS_OFICIALES[TARIFA_REFERENCIA];
      const rate = clase === "B" ? ref.B : ref.A;
      return { eur: round2(Math.max(MIN_EUR_PAGO, km * rate)), base: "REFERENCIA", n: 0, km: round2(km), eurKm: rate, concesionaria: ref.nombre, clase };
    }
  } else {
    const unico = (pago.op && t.unico?.ops?.[pago.op]) || t.unico?.global;
    if (unico) return { eur: round2(Math.max(MIN_EUR_PAGO, unico.v)), base: "UNICO", n: unico.n };
    if (reconocida) {
      const eurKm = eurPorKm(reconocida, clase);
      return { eur: round2(Math.max(MIN_EUR_CASETA_SUELTA, KM_CASETA_SUELTA * eurKm)), base: "TIPICO", n: 0, km: KM_CASETA_SUELTA, eurKm, concesionaria: reconocida.tarifa.nombre, clase, verificado: reconocida.tarifa.verificado };
    }
  }
  if (t.porPago) return { eur: round2(t.porPago.v), base: "UNICO", n: t.porPago.n };
  return { eur: EUR_POR_DEFECTO, base: "DEFECTO", n: 0 };
};

export const pagoTextoCorto = (pago) => (pago.h ? `${pago.d} → ${pago.h}` : pago.d);
