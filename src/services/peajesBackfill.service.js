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

// Que los peajes de los servicios anteriores no dependan de que alguien pulse el boton: al arrancar el servidor y cada pocas horas se completan los
// servicios que todavia no tienen su ruta o su GPS calculados (y se reintentan los que fallaron, p. ej. por el servidor de rutas publico).
const AUTO_PRIMERA_VEZ_MS = 3 * 60 * 1000;
const AUTO_CADA_MS = 6 * 60 * 60 * 1000;

export const startPeajesAutomaticos = () => {
  const tick = () => void iniciarRecalculoPeajes().catch((err) => console.error("[peajes] fallo el calculo automatico:", err.message));
  setTimeout(tick, AUTO_PRIMERA_VEZ_MS).unref();
  setInterval(tick, AUTO_CADA_MS).unref();
};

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
        // El GPS falta si nunca se pidio, o si se pidio antes de que se guardaran los peajes que cruzo (el recorrido ya esta, pero la ruta que quedo es
        // la planificada). Los viajes compactados guardan los peajes solo en su servicio principal: no se insiste con los demas.
        const faltaGps = gps && (servicio.recorridoEstado == null || (!servicio.compactadoId && servicio.recorridoEstado !== "SIN_DATOS" && servicio.fuenteRuta !== "GPS"));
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
