import { FALTANTES_DESDE } from "../config/faltantes.js";
import { findServiciosParaPeajes } from "../models/peajesRuta.model.js";
import { computeRecorridoSafe } from "./recorridoReal.service.js";
import { ensureCircuitSafe } from "./rutaEstimada.service.js";
import { getTarifario, invalidarTarifario } from "./peajesEstimados.service.js";

// Calcula los peajes por los que pasa cada servicio ya hecho (ruta planificada y, si el vehiculo tiene GPS, el recorrido real) para poder estimar
// el costo de los que el chofer no subio. Los servicios nuevos o editados se calculan solos (ver ensureCircuit y computeRecorrido): esto es para
// ponerse al dia con los anteriores. Va de a un servicio con una pausa, porque el servidor de rutas publico y OneSystec no aguantan ráfagas.
// Se puede cortar en cualquier momento (o reiniciarse el servidor): lo ya calculado se guarda y se retoma donde quedo.
const PAUSA_MS = 1200;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let job = null;

export const estadoRecalculoPeajes = () => (job ? { ...job } : { enCurso: false });

export const iniciarRecalculoPeajes = async ({ desde = FALTANTES_DESDE, gps = true } = {}) => {
  if (job?.enCurso) return { ...job, yaEstabaEnCurso: true };
  const servicios = await findServiciosParaPeajes({ desde: new Date(`${desde}T00:00:00Z`) });
  job = { enCurso: true, desde, gps, total: servicios.length, hechos: 0, conGps: 0, errores: 0, iniciadoAt: new Date().toISOString(), terminadoAt: null };
  const actual = job;
  void (async () => {
    const viajes = new Set();
    for (const servicio of servicios) {
      try {
        // Un viaje compactado se calcula una sola vez (el circuito y el GPS cubren todo el viaje).
        if (servicio.compactadoId && viajes.has(servicio.compactadoId)) {
          actual.hechos += 1;
          continue;
        }
        if (servicio.compactadoId) viajes.add(servicio.compactadoId);
        const faltaRuta = !servicio.tieneRuta;
        const faltaGps = gps && servicio.recorridoEstado == null;
        if (!faltaRuta && !faltaGps) {
          actual.hechos += 1;
          continue;
        }
        if (faltaRuta) await ensureCircuitSafe(servicio.id, { force: true });
        if (faltaGps) {
          await computeRecorridoSafe(servicio.id);
          actual.conGps += 1;
        }
      } catch (err) {
        actual.errores += 1;
        console.error("Recalculo de peajes:", servicio.codigo, err.message);
      }
      actual.hechos += 1;
      await sleep(PAUSA_MS);
    }
    actual.enCurso = false;
    actual.terminadoAt = new Date().toISOString();
    invalidarTarifario();
    await getTarifario().catch(() => null);
  })();
  return { ...actual };
};
