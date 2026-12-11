// Calculo por categoria (Junior, Senior, Master) de Pago a choferes, desde Octubre 2026 (payRates.js: pagoPorCategoria). Es lo que de verdad se paga.
// Es el mismo calculo que muestra la pantalla (Front: src/lib/categoriaPago.js); si cambia uno, cambia el otro.
//   Conduccion    = km / factor x 10 EUR (factor 85 si cumple los objetivos, 95 si no; los km de navette WIZZ no entran)
//   Navette WIZZ  = 200 EUR por navetta (tarifa fija)
//   Reperibilita  = salidas efectivas x 10 EUR
//   Esperas       = horas de espera aprobadas x 7 EUR
//   Actividad     = conduccion + navette + reperibilita + esperas
//   Resultado     = actividad + disponibilidad (100) + productividad (100) + ajuste manual
// Lo que la oficina cambio a mano (tabla categoria_pago_chofer) pisa el valor automatico campo por campo.
// Aqui no hay base de datos ni tarifas leidas de otro lado: es todo calculo puro, para poder probarlo.

export const CATEGORIAS = [
  { value: "JUNIOR", label: "Junior", metaKm: 6800, referencia: 1000 },
  { value: "SENIOR", label: "Senior", metaKm: 10500, referencia: 1400 },
  { value: "MASTER", label: "Master", metaKm: 12500, referencia: 1600 },
];
export const TARIFAS_CATEGORIA = {
  navettaWizzEur: 200,
  conduccionEur: 10,
  reperibilidadEur: 10,
  esperaEur: 7,
  salidasMeta: 10,
  bonoDisponibilidad: 100,
  bonoProductividad: 100,
};

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const has = (v) => v !== null && v !== undefined && v !== "";

// Categoria a la que llega el chofer por los km del mes (la mas alta cuya meta alcanza; Junior si no llega a ninguna).
export const categoriaPorKm = (km) => [...CATEGORIAS].reverse().find((c) => km >= c.metaKm)?.value ?? "JUNIOR";

// Navette WIZZ: todo servicio del cliente WIZZ (Fiumicino, Catania...) se paga a tarifa fija por navetta, no por km.
export const esNavettaWizz = (cliente) => /\bwizz\b/i.test(String(cliente ?? ""));

// Datos del chofer en el mes:
//   km, salidas (reperibilita), esperaHoras: lo mismo que suma Pago a choferes.
//   navettas / kmNavettas: servicios WIZZ y sus km (cuentan para la meta, no para la conduccion).
//   asistencia: { noTrabajados } o null si no se conoce.
// manual: lo guardado a mano ({ categoria, factor, conduccion, reperibilidad, esperas, disponibilidad, productividad, ajuste }, con null = automatico).
export const calcularCategoriaPago = ({ km = 0, salidas = 0, esperaHoras = 0, navettas = 0, kmNavettas = 0, asistencia = null }, manual = {}) => {
  const T = TARIFAS_CATEGORIA;
  const kmTotal = Number(km) || 0;
  const kmConduccion = Math.max(0, kmTotal - (Number(kmNavettas) || 0));
  const salidasN = Number(salidas) || 0;
  const esperaN = Number(esperaHoras) || 0;
  const faltas = asistencia?.noTrabajados ?? 0;

  const categoriaAuto = categoriaPorKm(kmTotal);
  const categoria = CATEGORIAS.find((c) => c.value === (manual.categoria || categoriaAuto)) ?? CATEGORIAS[0];

  const cumple = kmTotal >= categoria.metaKm && salidasN >= T.salidasMeta && (asistencia ? faltas === 0 : true);
  const factorAuto = cumple ? 85 : 95;
  const factor = has(manual.factor) ? Number(manual.factor) : factorAuto;

  const auto = {
    conduccion: round2((kmConduccion / factor) * T.conduccionEur),
    reperibilidad: round2(salidasN * T.reperibilidadEur),
    esperas: round2(esperaN * T.esperaEur),
    disponibilidad: salidasN >= T.salidasMeta && faltas === 0 ? T.bonoDisponibilidad : 0,
    productividad: kmTotal >= categoria.metaKm ? T.bonoProductividad : 0,
    ajuste: 0,
  };
  const valores = Object.fromEntries(Object.keys(auto).map((campo) => [campo, has(manual[campo]) ? round2(manual[campo]) : auto[campo]]));

  const pagoNavettas = round2((Number(navettas) || 0) * T.navettaWizzEur);
  const actividad = round2(valores.conduccion + pagoNavettas + valores.reperibilidad + valores.esperas);
  const resultado = round2(actividad + valores.disponibilidad + valores.productividad + valores.ajuste);

  return {
    categoria: categoria.value,
    categoriaLabel: categoria.label,
    categoriaManual: has(manual.categoria),
    metaKm: categoria.metaKm,
    factor,
    factorAuto,
    cumple,
    valores,
    pagoNavettas,
    actividad,
    resultado,
  };
};

// Reparte un importe entre servicios segun sus pesos, en centavos y sin perder ni inventar ninguno (la suma da exactamente el importe).
// Sin pesos (todos 0) se reparte por partes iguales entre los `fallback` indices (o entre todos).
export const repartirCentavos = (importe, pesos, fallback = null) => {
  const n = pesos.length;
  const out = new Array(n).fill(0);
  const cents = Math.round((Number(importe) || 0) * 100);
  if (n === 0 || cents === 0) return out;
  let w = pesos.map((p) => Math.max(0, Number(p) || 0));
  if (!(w.reduce((a, b) => a + b, 0) > 0)) {
    const idx = fallback && fallback.length ? fallback : pesos.map((_, i) => i);
    w = pesos.map((_, i) => (idx.includes(i) ? 1 : 0));
  }
  const suma = w.reduce((a, b) => a + b, 0);
  const crudos = w.map((p) => (cents * p) / suma);
  const pisos = crudos.map((c) => Math.floor(c + 1e-9));
  let resto = cents - pisos.reduce((a, b) => a + b, 0);
  const orden = crudos.map((c, i) => ({ i, frac: c - pisos[i] })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; resto > 0 && k < orden.length; k += 1, resto -= 1) pisos[orden[k].i] += 1;
  return pisos.map((c) => c / 100);
};

// Reparte el resultado del chofer entre sus servicios, para que el dashboard y los reportes por servicio sumen lo que de verdad se paga.
// servicios: [{ id, km, navette, reperibilidad, esperaHoras, enViaje }]; km = los km que cuentan para la conduccion de ese servicio.
// Cada pieza se reparte segun lo que cada servicio aporta a ella (km, salida de reperibilita, horas de espera); los bonos y el ajuste, segun los km.
// Devuelve Map(id -> { base, espera, reperibilidad, total }); base = conduccion + navette + bonos + ajuste, para que base + espera + reperibilidad = total.
export const repartirPorServicio = (calc, servicios) => {
  const resultado = new Map();
  if (!servicios.length) return resultado;
  const propios = servicios.map((s, i) => (s.enViaje ? -1 : i)).filter((i) => i >= 0);
  const fallback = propios.length ? propios : servicios.map((_, i) => i);
  const sinNavette = servicios.map((s, i) => (s.navette || s.enViaje ? -1 : i)).filter((i) => i >= 0);
  const fallbackConduccion = sinNavette.length ? sinNavette : fallback;

  const pesosKm = servicios.map((s) => (s.navette ? 0 : Math.max(0, Number(s.km) || 0)));
  const conduccion = repartirCentavos(calc.valores.conduccion, pesosKm, fallbackConduccion);
  const reperibilidad = repartirCentavos(calc.valores.reperibilidad, servicios.map((s) => (s.reperibilidad ? 1 : 0)), fallback);
  const espera = repartirCentavos(calc.valores.esperas, servicios.map((s) => Math.max(0, Number(s.esperaHoras) || 0)), fallback);
  const bonos = repartirCentavos(calc.valores.disponibilidad + calc.valores.productividad + calc.valores.ajuste, pesosKm, fallbackConduccion);

  servicios.forEach((s, i) => {
    const navette = s.navette ? TARIFAS_CATEGORIA.navettaWizzEur : 0;
    const base = round2(conduccion[i] + navette + bonos[i]);
    resultado.set(s.id, { base, espera: espera[i], reperibilidad: reperibilidad[i], total: round2(base + espera[i] + reperibilidad[i]) });
  });
  return resultado;
};
