import { env } from "../config/env.js";
import { flotaDesdeHub } from "../utils/hubSync.js";
import { cargarMandaPersonal, sincronizarPersonal } from "./hubPersonal.service.js";

// Sincronizacion con el hub GMNL Logistic: solo el personal interno, y solo si un admin lo activa alla (ver hubPersonal.service.js).
// La flota ya NO se sincroniza: los vehiculos se crean, editan y dan de baja aqui (Admin y Responsables).
// Corre al arrancar, cada 15 min y cuando el hub avisa por el webhook. NO avisa de vuelta al hub (no llama a emitHubEvent) para no
// crear un bucle. Un fallo se registra y la app sigue igual.
const EVERY_MS = 15 * 60 * 1000;
const MIN_GAP_MS = 30 * 1000;
let corriendo = false;
let otraVez = false; // llego un aviso mientras corria: se vuelve a correr al terminar
let programada = false; // llego un aviso antes de la espera minima: ya hay una corrida en cola
let ultima = 0;
let resumen = null;

export const hubSyncActivo = () => flotaDesdeHub(env);

export const sincronizarConHub = async ({ forzar = false } = {}) => {
  if (!hubSyncActivo()) return null;
  if (corriendo) { otraVez = true; return resumen; }
  if (!forzar && Date.now() - ultima < MIN_GAP_MS) {
    // Dos avisos seguidos del hub: el segundo no se pierde, corre en cuanto pasa la espera minima.
    if (!programada) {
      programada = true;
      setTimeout(() => { programada = false; void sincronizarConHub({ forzar: true }); }, MIN_GAP_MS).unref();
    }
    return resumen;
  }
  corriendo = true;
  ultima = Date.now();
  try {
    // Personal interno: solo cambia algo si GMNL dice que manda (ver hubPersonal.service.js).
    const personal = await sincronizarPersonal();
    resumen = { en: new Date().toISOString(), ...(personal ? { personal } : {}) };
    if (personal) console.info("[hub-sync]", JSON.stringify(resumen));
    return resumen;
  } catch (error) {
    console.warn(`[hub-sync] no se pudo sincronizar con el hub (${error.message}); la app sigue igual`);
    return null;
  } finally {
    corriendo = false;
    if (otraVez) {
      otraVez = false;
      setTimeout(() => void sincronizarConHub({ forzar: true }), 1000).unref();
    }
  }
};

export const startHubSync = () => {
  if (!hubSyncActivo()) return;
  void cargarMandaPersonal();
  setTimeout(() => void sincronizarConHub({ forzar: true }), 45 * 1000).unref();
  setInterval(() => void sincronizarConHub({ forzar: true }), EVERY_MS).unref();
};
