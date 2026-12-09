import { isEvaluable } from "../utils/faltantes.js";
import { claseDeCategoria } from "../utils/peajeTarifasOficiales.js";
import { construirTarifario, precioPago, pagoTextoCorto } from "../utils/peajeTarifa.js";
import { tollCoverage } from "../utils/tollCost.js";
import { findObservacionesTarifa, savePeajesRuta } from "../models/peajesRuta.model.js";

// Respaldo de los peajes: cuando el chofer no sube los comprobantes (mancatos) de un sentido del servicio ni declara "sin peaje", se estima
// con los peajes por los que paso (GPS) o por los que pasa su ruta (vehiculos sin GPS) y el tarifario aprendido de los mancatos.
// En cuanto el chofer sube el mancato (o declara "sin peaje"), ese sentido deja de estimarse: lo declarado siempre manda.

// El tarifario se arma con todos los servicios con mancatos: se guarda en memoria unos minutos.
const TARIFARIO_TTL_MS = 10 * 60 * 1000;
let tarifarioCache = null;
let tarifarioAt = 0;

export const invalidarTarifario = () => {
  tarifarioCache = null;
};

export const getTarifario = async () => {
  if (!tarifarioCache || Date.now() - tarifarioAt > TARIFARIO_TTL_MS) {
    const records = await findObservacionesTarifa();
    const observaciones = [];
    for (const record of records) {
      for (const [tramo, clave] of [["IDA", "ida"], ["VUELTA", "vuelta"]]) {
        const costos = record.mancatos.filter((m) => m.tramo === tramo).map((m) => Number(m.costo));
        const pagos = record.peajesRuta?.[clave];
        if (costos.length && pagos?.length) observaciones.push({ pagos, costos });
      }
    }
    tarifarioCache = construirTarifario(observaciones);
    tarifarioAt = Date.now();
  }
  return tarifarioCache;
};

const round2 = (value) => Math.round(value * 100) / 100;

// Estimacion de un servicio: { total, fuente, tramos: [{ tramo, cubierto, eur, pagos: [{ texto, eur, base, n }] }] } o null si no corresponde.
// El servicio trae lo necesario de los listados (faltantesCounts / faltantesGrupo / mancatos / sinPeaje*), igual que computeFaltantes.
export const estimarPeajes = (record, tarifario) => {
  const ruta = record.peajesRuta;
  if (!ruta || !isEvaluable(record) || record.faltantesMiembro) return null;
  const grupo = record.faltantesGrupo;
  const cobertura = tollCoverage({
    mancatos: grupo ? undefined : record.mancatos,
    counts: grupo ?? record.faltantesCounts,
    declared: grupo ?? record,
    manual: record.peajes,
  });
  const clase = claseDeCategoria(record.vehicle?.categoria);
  const tramos = [
    ["IDA", ruta.ida ?? [], cobertura.ida, cobertura.motivoIda],
    ["VUELTA", ruta.vuelta ?? [], cobertura.vuelta, cobertura.motivoVuelta],
  ].map(([tramo, pagos, cubierto, motivo]) => {
    if (cubierto) return { tramo, cubierto: motivo, eur: 0, pagos: [] };
    const priced = pagos.map((pago) => ({ texto: pagoTextoCorto(pago), ...precioPago(pago, tarifario, clase) }));
    return { tramo, cubierto: null, eur: round2(priced.reduce((s, p) => s + p.eur, 0)), pagos: priced };
  });
  const total = round2(tramos.reduce((s, t) => s + t.eur, 0));
  if (total <= 0 && tramos.every((t) => !t.pagos.length)) return null;
  return { total, fuente: ruta.fuente ?? "RUTA", tramos };
};

// Deja en cada servicio de la lista su estimacion (peajesEstimado) y el importe a sumar (peajesEstimadoEur). Sin peajes detectados no hace nada.
export const attachPeajesEstimados = async (records) => {
  if (!records.some((r) => r.peajesRuta)) return records;
  const tarifario = await getTarifario();
  for (const record of records) {
    record.peajesEstimado = estimarPeajes(record, tarifario);
    record.peajesEstimadoEur = record.peajesEstimado?.total ?? 0;
  }
  return records;
};

// Guarda los peajes que cruza el servicio (de la ruta planificada o del GPS). Nunca rompe el flujo que lo llama.
export const guardarPeajesRuta = async (recordId, { fuente, ida, vuelta }) => {
  try {
    await savePeajesRuta(recordId, { fuente, ida, vuelta, at: new Date().toISOString() });
  } catch (err) {
    console.error("No se pudieron guardar los peajes del servicio:", err.message);
  }
};

// Parte los peajes que cruzo el GPS (en orden de cruce, con el vertice de la linea donde se cruzan) en ida y vuelta: lo que se cruza hasta el
// punto de la linea mas cercano a la ultima parada es la ida; lo que sigue, la vuelta.
export const partirIdaVuelta = (peajes, coordenadas, paradaFinal) => {
  if (!paradaFinal || !coordenadas?.length) return { ida: peajes, vuelta: [] };
  const k = Math.cos((paradaFinal.lat * Math.PI) / 180);
  let corte = 0;
  let mejor = Infinity;
  coordenadas.forEach(([lng, lat], i) => {
    const d = ((lat - paradaFinal.lat) ** 2) + (((lng - paradaFinal.lng) * k) ** 2);
    if (d < mejor) {
      mejor = d;
      corte = i;
    }
  });
  return { ida: peajes.filter((p) => p.orden <= corte), vuelta: peajes.filter((p) => p.orden > corte) };
};
