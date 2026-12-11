import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { resend } from "../config/resend.js";
import { SIN_ASIGNAR_CORREO } from "../constants/sinAsignar.js";
import { buildAccesoGmnlEmail } from "../emails/accesoGmnlEmail.js";
import { AppError } from "../utils/AppError.js";
import { flotaDesdeHub, hubAppUrl } from "../utils/hubSync.js";
import {
  claveDocPersona, claveFotoPersona, DOC_AQUI_A_HUB, docsParaHub, esPersonalInterno, MAX_DOC_PERSONA_BYTES, personaParaHub, planDocsPersonal, planPersonal,
} from "../utils/hubPersonal.js";
import { deleteObject, getObjectBuffer, uploadObject } from "./storage.service.js";
import { updateUserById } from "../models/user.model.js";

// Personal interno desde GMNL Logistic (ver utils/hubPersonal.js). Corre dentro de la sincronizacion con el hub (HUB_SYNC=1), pero
// solo cambia algo cuando GMNL dice `manda: true` (lo activa un admin en GMNL > Trabajadores). Ese "manda" se guarda en la base
// (sync_state "hub-personal") para que los bloqueos de edicion valgan tambien justo despues de un reinicio.
const TIMEOUT_MS = 15 * 1000;
const DOC_TIMEOUT_MS = 25 * 1000;
const FUENTE = "hub-personal";
let manda = false;
let mandaCargado = false;
let resumen = null;

const claveSync = () => env.HUB_SYNC_KEY || env.HUB_API_KEY;
const configurado = () => flotaDesdeHub(env);
export const ultimoResumenPersonal = () => resumen;

export const cargarMandaPersonal = async () => {
  try {
    const s = await prisma.syncState.findUnique({ where: { source: FUENTE } });
    manda = Boolean(s?.lastRunErrorLog?.manda);
  } catch {
    manda = false;
  }
  mandaCargado = true;
  return manda;
};
const guardarManda = async (valor) => {
  if (valor === manda && mandaCargado) return;
  manda = valor;
  mandaCargado = true;
  await prisma.syncState.upsert({
    where: { source: FUENTE },
    create: { source: FUENTE, lastSyncedAt: new Date(), lastRunErrorLog: { manda: valor } },
    update: { lastSyncedAt: new Date(), lastRunErrorLog: { manda: valor } },
  }).catch((e) => console.warn(`[hub-personal] no se pudo guardar el estado (${e.message})`));
};

// ¿GMNL manda en el personal interno? (con la sincronizacion encendida). Sin cargar aun: se lee de la base.
export const personalDesdeGmnl = async () => {
  if (!configurado()) return false;
  if (!mandaCargado) await cargarMandaPersonal();
  return manda;
};

const hubFetch = (recurso, init = {}, timeout = TIMEOUT_MS) =>
  fetch(hubAppUrl(env.HUB_URL, "trasporti", recurso), {
    ...init,
    headers: { "X-Integration-Key": claveSync(), Accept: "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeout),
  });

const leerHub = async () => {
  const res = await hubFetch("trabajadores?completo=1");
  if (!res.ok) throw new Error(`el hub respondio ${res.status} en trabajadores`);
  const j = await res.json();
  if (!Array.isArray(j?.trabajadores)) throw new Error("el hub no devolvio la lista completa del personal (GMNL sin actualizar)");
  return j;
};

const SELECT_USER = { id: true, nombre: true, apellido: true, numeroCelular: true, correoElectronico: true, fechaNacimiento: true, direccion: true, estado: true, hubId: true, hubClaveVersion: true, cargo: true, imagenPerfilKey: true };
const personalDeAqui = async () => {
  const todos = await prisma.user.findMany({ select: SELECT_USER });
  return { todos, internos: todos.filter((u) => esPersonalInterno(u, SIN_ASIGNAR_CORREO)) };
};

const calcular = async () => {
  const [hub, { todos, internos }] = await Promise.all([leerHub(), personalDeAqui()]);
  const plan = planPersonal(internos, hub.trabajadores, { todosLosCorreos: todos });
  const enlazados = internos.filter((u) => u.hubId != null).map((u) => u.id);
  const docsLocales = enlazados.length ? await prisma.documento.findMany({ where: { usuarioId: { in: enlazados } }, select: { id: true, usuarioId: true, tipoDocumento: true, archivoKey: true, fechaScadenza: true, updatedAt: true } }) : [];
  const conDocs = internos.map((u) => ({ ...u, documentos: docsLocales.filter((d) => d.usuarioId === u.id) }));
  return { hub, plan, docs: planDocsPersonal(conDocs, hub.trabajadores) };
};

const dia = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d);
const legible = (data) => Object.fromEntries(Object.entries(data).filter(([k]) => k !== "password").map(([k, v]) => [k, dia(v)]));

// Lo que haria la sincronizacion del personal ahora mismo, sin cambiar nada.
export const simularPersonal = async () => {
  if (!configurado()) throw new AppError("La sincronizacion con GMNL no esta encendida (HUB_SYNC, HUB_URL y su clave)", 409);
  const { hub, plan, docs } = await calcular();
  return {
    manda: Boolean(hub.manda), totalHub: hub.trabajadores.length,
    crear: plan.crear.map((c) => ({ hubId: c.hubId, nombre: c.nombre, datos: legible(c.data) })),
    actualizar: plan.actualizar.map((a) => ({ nombre: a.nombre, campos: a.campos, cambios: legible(a.data) })),
    desactivar: plan.desactivar.map(({ nombre, motivo }) => ({ nombre, motivo })),
    desactivarFrenado: plan.desactivarFrenado && { tope: plan.desactivarFrenado.tope, pendientes: plan.desactivarFrenado.pendientes.map(({ nombre, motivo }) => ({ nombre, motivo })) },
    omitidos: plan.omitidos, soloEnExpress: plan.soloAqui,
    documentos: { porDescargar: docs.descargar.map(({ usuarioId, tipoHub, firma }) => ({ usuarioId, documento: tipoHub, firma })), fechas: docs.fechas.length, omitidos: docs.omitidos },
    ultimoResumen: resumen,
  };
};

const bajar = async (ruta, mimeEsperado) => {
  const res = await hubFetch(ruta, {}, DOC_TIMEOUT_MS);
  if (!res.ok) throw new Error(`el hub respondio ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length || buffer.length > MAX_DOC_PERSONA_BYTES) throw new Error("archivo vacio o demasiado grande");
  const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (mime !== mimeEsperado) throw new Error(`tipo de archivo inesperado (${mime})`);
  return buffer;
};

const aplicarPlan = async (plan) => {
  const errores = [];
  const intentar = async (nombre, fn) => {
    try { await fn(); return true; } catch (e) { errores.push({ nombre, error: String(e.message ?? e).slice(0, 160) }); return false; }
  };
  let creados = 0, actualizados = 0, desactivados = 0;
  for (const c of plan.crear) if (await intentar(c.nombre, () => prisma.user.create({ data: c.data }))) creados++;
  for (const a of plan.actualizar) {
    const data = { ...a.data, ...(a.data.passwordChangedAt ? { passwordChangedAt: new Date() } : {}) };
    if (await intentar(a.nombre, () => updateUserById(a.id, data))) actualizados++;
  }
  for (const d of plan.desactivar) if (await intentar(d.nombre, () => updateUserById(d.id, { estado: "INACTIVO" }))) desactivados++;
  return { creados, actualizados, desactivados, errores };
};

const aplicarDocs = async (docs) => {
  const errores = [];
  let bajados = 0, fechas = 0;
  for (const f of docs.fechas) {
    try { await prisma.documento.update({ where: { id: f.documentoId }, data: { fechaScadenza: f.fechaScadenza } }); fechas++; } catch (e) { errores.push({ documentoId: f.documentoId, error: String(e.message ?? e).slice(0, 160) }); }
  }
  for (const d of docs.descargar) {
    try {
      if (d.tipoHub === "foto") {
        const buffer = await bajar(`trabajadores/${d.hubId}/foto`, d.mime);
        const key = claveFotoPersona(d.usuarioId, d.firma, d.mime);
        await uploadObject(key, buffer, d.mime);
        await updateUserById(d.usuarioId, { imagenPerfilKey: key });
      } else {
        const buffer = await bajar(`trabajadores/${d.hubId}/documentos/${d.tipoHub}`, d.mime);
        const key = claveDocPersona(d.usuarioId, d.tipo, d.firma, d.mime);
        await uploadObject(key, buffer, d.mime);
        const fechaScadenza = d.vence ? new Date(`${d.vence}T00:00:00.000Z`) : null;
        if (d.documentoId) await prisma.documento.update({ where: { id: d.documentoId }, data: { archivoKey: key, mimeType: d.mime, fechaScadenza } });
        else await prisma.documento.create({ data: { usuarioId: d.usuarioId, tipoDocumento: d.tipo, archivoKey: key, mimeType: d.mime, fechaScadenza } });
        // Si lo tenia marcado como "no tengo", ya no.
        const u = await prisma.user.findUnique({ where: { id: d.usuarioId }, select: { documentosNoTiene: true } });
        if (u?.documentosNoTiene?.includes(d.tipo)) await updateUserById(d.usuarioId, { documentosNoTiene: u.documentosNoTiene.filter((t) => t !== d.tipo) });
      }
      if (d.keyAnterior) await deleteObject(d.keyAnterior).catch(() => {});
      bajados++;
    } catch (e) {
      errores.push({ usuarioId: d.usuarioId, documento: d.tipoHub, error: String(e.message ?? e).slice(0, 160) });
    }
  }
  return { bajados, fechas, errores };
};

let corriendo = null;
// Lee el personal del hub y, si GMNL manda, lo aplica. Devuelve el resumen (o null si no hay nada que hacer).
export const sincronizarPersonal = async () => {
  if (!configurado()) return null;
  if (corriendo) return corriendo; // dos pedidos a la vez: el segundo espera al primero
  corriendo = (async () => {
    try {
      const { hub, plan, docs } = await calcular();
      await guardarManda(Boolean(hub.manda));
      if (!hub.manda) { resumen = { en: new Date().toISOString(), manda: false }; return resumen; }
      const p = await aplicarPlan(plan);
      const d = await aplicarDocs(docs);
      resumen = {
        en: new Date().toISOString(), manda: true,
        personasCreadas: p.creados, personasActualizadas: p.actualizados, personasDesactivadas: p.desactivados,
        desactivarFrenado: plan.desactivarFrenado ? plan.desactivarFrenado.pendientes.map((x) => x.nombre) : null,
        personasSoloEnExpress: plan.soloAqui.length, personasOmitidas: plan.omitidos.length,
        documentosBajados: d.bajados, fechasActualizadas: d.fechas, errores: [...p.errores, ...d.errores],
      };
      if (plan.desactivarFrenado) console.warn(`[hub-personal] NO se desactivo a nadie: serian ${plan.desactivarFrenado.pendientes.length} (tope ${plan.desactivarFrenado.tope}). Revisar en GMNL.`);
      console.info("[hub-personal]", JSON.stringify(resumen));
      return resumen;
    } catch (e) {
      console.warn(`[hub-personal] no se pudo sincronizar el personal (${e.message}); la app sigue igual`);
      return null;
    } finally {
      corriendo = null;
    }
  })();
  return corriendo;
};

// ---------------------------------------------------------------------------------------------------------------------------
// Carga inicial (aqui -> GMNL): cada persona interna ACTIVA se enlaza con su ficha de GMNL (o GMNL la crea) y GMNL completa solo lo
// que le falta. Despues se mandan los documentos y la foto que GMNL no tenga. Se puede repetir: lo ya enlazado o ya cargado no se duplica.
// excluir: ids de aqui que no se cargan (por ejemplo cuentas de prueba).
const mandarJson = async (ruta, cuerpo, usuario) => {
  const res = await hubFetch(ruta, { method: "POST", headers: { "Content-Type": "application/json", ...(usuario ? { "X-GMNL-Usuario": usuario } : {}) }, body: JSON.stringify(cuerpo) }, DOC_TIMEOUT_MS);
  const j = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, j };
};
const dataUrl = (mime, buffer) => `data:${mime};base64,${buffer.toString("base64")}`;
const nombreDe = (u) => `${u.nombre} ${u.apellido}`.trim();

export const cargaInicialPersonal = async ({ aplicar = false, excluir = [] } = {}) => {
  if (!configurado()) throw new AppError("La sincronizacion con GMNL no esta encendida (HUB_SYNC, HUB_URL y su clave)", 409);
  const { internos } = await personalDeAqui();
  const activos = internos.filter((u) => u.estado === "ACTIVO" && !excluir.includes(u.id));
  const docs = await prisma.documento.findMany({ where: { usuarioId: { in: activos.map((u) => u.id) } }, select: { id: true, usuarioId: true, tipoDocumento: true, archivoKey: true, mimeType: true, fechaScadenza: true, updatedAt: true } });
  if (!aplicar) {
    return {
      aplicado: false,
      personas: activos.map((u) => ({ id: u.id, nombre: nombreDe(u), cargo: u.cargo, enlazado: u.hubId != null, documentos: docsParaHub(docs.filter((d) => d.usuarioId === u.id)).map((d) => d.tipoHub), foto: Boolean(u.imagenPerfilKey) })),
      excluidos: internos.filter((u) => excluir.includes(u.id)).map(nombreDe),
    };
  }
  const resultado = [];
  for (const u of activos) {
    const r = { id: u.id, nombre: nombreDe(u), documentos: {}, foto: null };
    try {
      const c = await mandarJson("trabajadores/carga-inicial", personaParaHub(u));
      if (!c.ok || !Number.isInteger(c.j?.id)) throw new Error(c.j?.error ?? `el hub respondio ${c.status}`);
      Object.assign(r, { hubId: c.j.id, enGmnl: c.j.creado ? "ficha nueva" : `enlazado por ${c.j.por}`, completados: c.j.completados ?? [] });
      if (u.hubId !== c.j.id) await updateUserById(u.id, { hubId: c.j.id });
      for (const d of docsParaHub(docs.filter((x) => x.usuarioId === u.id))) {
        try {
          const buffer = await getObjectBuffer(d.archivoKey);
          const m = await mandarJson(`trabajadores/${c.j.id}/documentos/${d.tipoHub}`, { archivo: dataUrl(d.mimeType, buffer), nombre: d.archivoKey.split("/").pop(), vence: dia(d.fechaScadenza) ?? null, soloSiFalta: true }, "carga inicial");
          r.documentos[d.tipoHub] = m.status === 409 ? "GMNL ya lo tenia" : m.ok ? "copiado a GMNL" : `no se copio: ${m.j?.error ?? m.status}`;
        } catch (e) {
          r.documentos[d.tipoHub] = `no se copio: ${String(e.message ?? e).slice(0, 100)}`;
        }
      }
      if (u.imagenPerfilKey) {
        try {
          const buffer = await getObjectBuffer(u.imagenPerfilKey);
          const mime = u.imagenPerfilKey.endsWith(".png") ? "image/png" : u.imagenPerfilKey.endsWith(".jpg") ? "image/jpeg" : "image/webp";
          const m = await mandarJson(`trabajadores/${c.j.id}/foto`, { foto: dataUrl(mime, buffer), soloSiFalta: true }, "carga inicial");
          r.foto = m.status === 409 ? "GMNL ya tenia foto" : m.ok ? "copiada a GMNL" : `no se copio: ${m.j?.error ?? m.status}`;
        } catch (e) {
          r.foto = `no se copio: ${String(e.message ?? e).slice(0, 100)}`;
        }
      }
    } catch (e) {
      r.error = String(e.message ?? e).slice(0, 160);
    }
    resultado.push(r);
  }
  return { aplicado: true, personas: resultado, excluidos: internos.filter((u) => excluir.includes(u.id)).map(nombreDe) };
};

// ---------------------------------------------------------------------------------------------------------------------------
// Con GMNL mandando, lo que se sube aqui para una persona enlazada se manda primero a GMNL (si GMNL no lo acepta, no se guarda nada).
const enlazadoConGmnl = async (usuarioId) => {
  if (!(await personalDesdeGmnl())) return null;
  const u = await prisma.user.findUnique({ where: { id: usuarioId }, select: { hubId: true } });
  return u?.hubId ?? null;
};
const quien = (actor) => `${actor?.nombre ?? ""} ${actor?.apellido ?? ""}`.trim() || actor?.correoElectronico || "usuario";

export const reenviarDocumentoAGmnl = async (actor, usuarioId, tipoDocumento, archivo, fechaScadenza) => {
  const hubId = await enlazadoConGmnl(usuarioId);
  if (!hubId) return false;
  const tipoHub = DOC_AQUI_A_HUB[tipoDocumento];
  if (!tipoHub) throw new AppError("Ese tipo de documento no existe en GMNL Logistic", 400);
  let r;
  try {
    r = await mandarJson(`trabajadores/${hubId}/documentos/${tipoHub}`, {
      ...(archivo ? { archivo: dataUrl(archivo.mimeType, archivo.buffer), nombre: archivo.nombre ?? null } : {}),
      vence: fechaScadenza ? dia(fechaScadenza instanceof Date ? fechaScadenza : new Date(fechaScadenza)) : null,
    }, quien(actor));
  } catch {
    throw new AppError("No se pudo guardar en GMNL Logistic (no responde). Intentalo de nuevo en un momento.", 502);
  }
  if (!r.ok) throw new AppError(r.j?.error ? `GMNL Logistic no lo acepto: ${r.j.error}` : `GMNL Logistic no lo acepto (${r.status})`, r.status === 413 ? 413 : 502);
  return true;
};

export const reenviarFotoAGmnl = async (actor, usuarioId, buffer, mime) => {
  const hubId = await enlazadoConGmnl(usuarioId);
  if (!hubId) return false;
  let r;
  try {
    r = await mandarJson(`trabajadores/${hubId}/foto`, { foto: dataUrl(mime, buffer) }, quien(actor));
  } catch {
    throw new AppError("No se pudo guardar la foto en GMNL Logistic (no responde). Intentalo de nuevo en un momento.", 502);
  }
  if (!r.ok) throw new AppError(r.j?.error ? `GMNL Logistic no acepto la foto: ${r.j.error}` : `GMNL Logistic no acepto la foto (${r.status})`, 502);
  return true;
};

// ---------------------------------------------------------------------------------------------------------------------------
// Aviso de GMNL con una contrasena nueva (webhook firmado): se aplica el personal ya (crea la cuenta o pone el hash) y se mandan los
// datos de acceso a quien eligio GMNL. La contrasena solo pasa por aqui para el correo: no se guarda ni se registra.
export const atenderClaveDeGmnl = async ({ trabajadorId, avisarA, clave, usuario }) => {
  const correo = String(avisarA ?? "").trim().toLowerCase();
  if (!Number.isInteger(Number(trabajadorId)) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo) || typeof clave !== "string" || clave.length < 8) {
    return { correo: false, motivo: "aviso incompleto" };
  }
  await sincronizarPersonal();
  if (!manda) return { correo: false, motivo: "GMNL todavia no manda en el personal de Express" };
  const u = await prisma.user.findUnique({ where: { hubId: Number(trabajadorId) }, select: { nombre: true, apellido: true, correoElectronico: true } });
  if (!u) return { correo: false, motivo: "Express no pudo crear la cuenta (revisa correo y acceso en GMNL)" };
  const { subject, html, text } = buildAccesoGmnlEmail({ nombrePersona: nombreDe(u), correoAcceso: u.correoElectronico, clave, creadoPor: usuario });
  try {
    const r = await resend.emails.send({ from: env.RESEND_FROM_EMAIL, to: correo, subject, html, text });
    if (r?.error) return { correo: false, motivo: `el correo fallo (${String(r.error.message ?? r.error).slice(0, 80)})` };
  } catch (e) {
    return { correo: false, motivo: `el correo fallo (${String(e.message ?? e).slice(0, 80)})` };
  }
  return { correo: true, motivo: null };
};
