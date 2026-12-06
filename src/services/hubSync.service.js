import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { hubAppUrl, hubSyncEnabled, planVehicles, planWorkers } from "../utils/hubSync.js";

// Lee del hub GMNL Logistic las personas y los vehiculos de Trasporti (solo lectura en el hub) y actualiza los datos que ya existen aqui.
// Es opcional: solo corre con HUB_SYNC=1, HUB_URL y HUB_API_KEY (la clave GMNL_API_KEYS_TRASPORTI del hub). NO avisa de vuelta al hub
// (no llama a emitHubEvent) para no crear un bucle. Un fallo se registra y la app sigue igual.
const TIMEOUT_MS = 10 * 1000;
const EVERY_MS = 15 * 60 * 1000;
const MIN_GAP_MS = 30 * 1000;
let corriendo = false;
let ultima = 0;
let resumen = null;

const claveSync = () => env.HUB_SYNC_KEY || env.HUB_API_KEY;
export const hubSyncActivo = () => hubSyncEnabled(env.HUB_SYNC, env.HUB_URL, claveSync());
export const ultimoResumenHubSync = () => resumen;

const pedir = async (recurso) => {
  const res = await fetch(hubAppUrl(env.HUB_URL, "trasporti", recurso), {
    headers: { "X-Integration-Key": claveSync(), Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`el hub respondio ${res.status} en ${recurso}`);
  return res.json();
};

export const sincronizarConHub = async ({ forzar = false } = {}) => {
  if (!hubSyncActivo() || corriendo) return null;
  if (!forzar && Date.now() - ultima < MIN_GAP_MS) return resumen;
  corriendo = true;
  ultima = Date.now();
  try {
    const [personas, vehiculosHub] = await Promise.all([pedir("trabajadores"), pedir("vehiculos")]);
    const [users, vehiculos] = await Promise.all([
      prisma.user.findMany({ select: { id: true, nombre: true, apellido: true, numeroCelular: true, correoElectronico: true } }),
      prisma.vehiculo.findMany({ select: { id: true, targa: true, modelo: true } }),
    ]);
    const p = planWorkers(users, personas.trabajadores);
    const v = planVehicles(vehiculos, vehiculosHub.vehiculos);
    for (const c of p.cambios) await prisma.user.update({ where: { id: c.id }, data: c.data });
    for (const c of v.cambios) await prisma.vehiculo.update({ where: { id: c.id }, data: c.data });
    resumen = {
      en: new Date().toISOString(),
      personasActualizadas: p.cambios.length, personasSinCuenta: p.sinCuenta.length,
      vehiculosActualizados: v.cambios.length, vehiculosSinFicha: v.sinVehiculo.length,
    };
    console.info("[hub-sync]", JSON.stringify(resumen));
    return resumen;
  } catch (error) {
    console.warn(`[hub-sync] no se pudo sincronizar con el hub (${error.message}); la app sigue igual`);
    return null;
  } finally {
    corriendo = false;
  }
};

export const startHubSync = () => {
  if (!hubSyncActivo()) return;
  setTimeout(() => void sincronizarConHub({ forzar: true }), 45 * 1000).unref();
  setInterval(() => void sincronizarConHub({ forzar: true }), EVERY_MS).unref();
};
