import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_TARGA } from "../constants/sinAsignar.js";
import { claveDocHub, flotaDesdeHub, hubAppUrl, MAX_DOC_BYTES, planDocs, planFlota, planWorkers } from "../utils/hubSync.js";
import { deleteObject, uploadObject } from "./storage.service.js";
import { invalidateVehiclesCache } from "./vehicle.service.js";

// Sincronizacion con el hub GMNL Logistic, que es la fuente principal de la flota (ver planFlota en utils/hubSync.js).
//  - Vehiculos: con HUB_SYNC=1, HUB_URL y HUB_SYNC_KEY (o HUB_API_KEY) se crean, actualizan y archivan segun el hub. Nunca se borra nada.
//  - Personas: solo con HUB_SYNC_PERSONAS=1 ademas (actualiza nombre, apellido y telefono de las cuentas que ya existen).
// Corre al arrancar, cada 15 min y cuando el hub avisa por el webhook. NO avisa de vuelta al hub (no llama a emitHubEvent) para no
// crear un bucle. Un fallo se registra y la app sigue igual.
// simularFlota() calcula lo mismo SIN aplicar nada: sirve para revisar antes de encender HUB_SYNC=1.
const TIMEOUT_MS = 10 * 1000;
const EVERY_MS = 15 * 60 * 1000;
const MIN_GAP_MS = 30 * 1000;
const DOC_TIMEOUT_MS = 20 * 1000;
let corriendo = false;
let otraVez = false; // llego un aviso mientras corria: se vuelve a correr al terminar
let programada = false; // llego un aviso antes de la espera minima: ya hay una corrida en cola
let ultima = 0;
let resumen = null;

const claveSync = () => env.HUB_SYNC_KEY || env.HUB_API_KEY;
export const hubSyncActivo = () => flotaDesdeHub(env);
export const hubSyncConfigurado = () => Boolean(String(env.HUB_URL ?? "").trim() && String(claveSync() ?? "").trim());
export const ultimoResumenHubSync = () => resumen;

const pedir = async (recurso) => {
  const res = await fetch(hubAppUrl(env.HUB_URL, "trasporti", recurso), {
    headers: { "X-Integration-Key": claveSync(), Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`el hub respondio ${res.status} en ${recurso}`);
  return res.json();
};

const vehiculosDeAqui = () =>
  prisma.vehiculo.findMany({
    where: { NOT: { targa: SIN_ASIGNAR_TARGA } },
    select: { id: true, targa: true, modelo: true, combustible: true, categoria: true, poliza: true, rTecnica: true, estado: true, empresa: true, hubId: true, archivado: true, libretoKey: true, assicurazioneKey: true, bolloKey: true, otroDocKey: true, imagenKey: true,
      kmActual: true, kmUltimoMantenimiento: true, kmGmnl: true, marca: true, tipo: true, anio: true, vin: true, codigo: true, notas: true, estadoNota: true,
      fechaCompra: true, titular: true, companiaSeguro: true, estadoCobertura: true, bolloVence: true, otroDocVence: true },
  });

const calcularFlota = async () => {
  const [hub, locales] = await Promise.all([pedir("vehiculos?todos=1"), vehiculosDeAqui()]);
  return { plan: planFlota(locales, hub.vehiculos), docs: planDocs(locales, hub.vehiculos), totalHub: (hub.vehiculos ?? []).length, totalAqui: locales.length };
};

const dia = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d);
const legible = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, dia(v)]));

// Lo que haria la sincronizacion de la flota ahora mismo, sin cambiar nada.
export const simularFlota = async () => {
  if (!hubSyncConfigurado()) throw new Error("Falta HUB_URL o la clave del hub (HUB_SYNC_KEY)");
  const { plan, docs, totalHub, totalAqui } = await calcularFlota();
  return {
    activo: hubSyncActivo(), totalHub, totalAqui,
    crear: plan.crear.map((c) => ({ targa: c.targa, hubId: c.hubId, datos: legible(c.data) })),
    actualizar: plan.actualizar.map((a) => ({ targa: a.targa, cambios: legible(a.data) })),
    archivar: plan.archivar.map(({ targa, motivo }) => ({ targa, motivo })),
    archivoFrenado: plan.archivoFrenado && { tope: plan.archivoFrenado.tope, pendientes: plan.archivoFrenado.pendientes.map(({ targa, motivo }) => ({ targa, motivo })) },
    documentos: { porDescargar: docs.descargar.map(({ id, documento, firma, mime }) => ({ vehiculoId: id, documento, firma, mime })), omitidos: docs.omitidos },
    omitidos: plan.omitidos,
    soloEnExpress: plan.soloAqui,
    ultimoResumen: resumen,
  };
};

const aplicarFlota = async (plan) => {
  const errores = [];
  const intentar = async (targa, fn) => {
    try { await fn(); return true; } catch (e) { errores.push({ targa, error: String(e.message ?? e).slice(0, 160) }); return false; }
  };
  let creados = 0, actualizados = 0, archivados = 0;
  for (const c of plan.crear) if (await intentar(c.targa, () => prisma.vehiculo.create({ data: c.data }))) creados++;
  for (const a of plan.actualizar) if (await intentar(a.targa, () => prisma.vehiculo.update({ where: { id: a.id }, data: a.data }))) actualizados++;
  for (const a of plan.archivar) if (await intentar(a.targa, () => prisma.vehiculo.update({ where: { id: a.id }, data: { archivado: true, mostrarEnMapa: false } }))) archivados++;
  if (creados + actualizados + archivados > 0) invalidateVehiclesCache();
  return { creados, actualizados, archivados, errores };
};

// Baja de GMNL el Libretto / Seguro que cambio y lo guarda como Libreto / Assicurazione. Primero sube el nuevo y recien despues quita el anterior.
const aplicarDocs = async (docs) => {
  const errores = [];
  let actualizados = 0;
  for (const d of docs.descargar) {
    try {
      const res = await fetch(hubAppUrl(env.HUB_URL, "trasporti", `vehiculos/${d.hubId}/${d.ruta}`), {
        headers: { "X-Integration-Key": claveSync() },
        signal: AbortSignal.timeout(DOC_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`el hub respondio ${res.status}`);
      const buffer = Buffer.from(await res.arrayBuffer());
      if (!buffer.length || buffer.length > MAX_DOC_BYTES) throw new Error("archivo vacio o demasiado grande");
      const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (mime !== d.mime) throw new Error(`tipo de archivo inesperado (${mime})`);
      const key = claveDocHub(d.id, d.sub, d.firma, mime);
      await uploadObject(key, buffer, mime);
      await prisma.vehiculo.update({ where: { id: d.id }, data: { [d.campo]: key } });
      if (d.keyAnterior && d.keyAnterior !== key) await deleteObject(d.keyAnterior).catch(() => {});
      actualizados++;
    } catch (e) {
      errores.push({ vehiculoId: d.id, documento: d.documento, error: String(e.message ?? e).slice(0, 160) });
    }
  }
  if (actualizados > 0) invalidateVehiclesCache();
  return { actualizados, errores };
};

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
    const { plan, docs } = await calcularFlota();
    const flota = await aplicarFlota(plan);
    const documentos = await aplicarDocs(docs);
    const r = {
      en: new Date().toISOString(),
      vehiculosCreados: flota.creados, vehiculosActualizados: flota.actualizados, vehiculosArchivados: flota.archivados,
      vehiculosSoloEnExpress: plan.soloAqui.length, vehiculosOmitidos: plan.omitidos.length,
      archivoFrenado: plan.archivoFrenado ? plan.archivoFrenado.pendientes.map((p) => p.targa) : null,
      documentosActualizados: documentos.actualizados, documentosOmitidos: docs.omitidos.length,
      errores: [...flota.errores, ...documentos.errores],
    };
    if (env.HUB_SYNC_PERSONAS === "1") {
      const personas = await pedir("trabajadores");
      const users = await prisma.user.findMany({ select: { id: true, nombre: true, apellido: true, numeroCelular: true, correoElectronico: true } });
      const p = planWorkers(users, personas.trabajadores);
      for (const c of p.cambios) await prisma.user.update({ where: { id: c.id }, data: c.data });
      Object.assign(r, { personasActualizadas: p.cambios.length, personasSinCuenta: p.sinCuenta.length });
    }
    resumen = r;
    if (plan.archivoFrenado) console.warn(`[hub-sync] NO se archivo nada: serian ${plan.archivoFrenado.pendientes.length} (tope ${plan.archivoFrenado.tope}). Revisar en GMNL.`);
    console.info("[hub-sync]", JSON.stringify(r));
    return r;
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
  setTimeout(() => void sincronizarConHub({ forzar: true }), 45 * 1000).unref();
  setInterval(() => void sincronizarConHub({ forzar: true }), EVERY_MS).unref();
};
