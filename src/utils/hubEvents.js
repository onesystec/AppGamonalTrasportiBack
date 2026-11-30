import { createHmac, timingSafeEqual } from "node:crypto";

// Avisos al hub GMNL Logistic (quien hizo que cambio). Funciones puras: se prueban sin base de datos ni red.
// Contrato: docs/INTEGRACION.md del hub (POST /api/v1/eventos, firma HMAC-SHA256 de "<timestamp>.<cuerpo>").

export const hubEventsConfigured = (hubUrl, key) => Boolean(String(hubUrl ?? "").trim() && String(key ?? "").trim());

export const hubEventsUrl = (hubUrl) => `${String(hubUrl).trim().replace(/\/+$/, "")}/api/v1/eventos`;

export const signBody = (secret, timestamp, body) => createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

// Solo los campos permitidos: nunca contrasenas, tokens, documentos ni datos de pago.
export const pick = (obj, fields) => {
  if (!obj || typeof obj !== "object") return null;
  const out = {};
  for (const f of fields) if (obj[f] !== undefined && obj[f] !== null) out[f] = obj[f] instanceof Date ? obj[f].toISOString() : obj[f];
  return Object.keys(out).length ? out : null;
};

export const CAMPOS = {
  vehiculo: ["id", "targa", "marca", "modelo", "tipo", "anio", "estado", "kmActual", "mapaVisible"],
  chofer: ["id", "nombre", "apellido", "numeroCelular", "estado", "cargo"],
  usuario: ["id", "nombre", "apellido", "estado", "cargo"],
  servicio: ["id", "estado", "fechaServicio", "driverId", "vehicleId", "cliente", "origen", "destino"],
};

export const entidadDeUsuario = (user) => (user?.cargo === "CHOFER" ? "chofer" : "usuario");

export const quienEs = (actor) => {
  if (!actor) return null;
  const nombre = [actor.nombre, actor.apellido].filter(Boolean).join(" ").trim();
  return actor.email || nombre || (actor.id != null ? String(actor.id) : null);
};

export const buildEvent = ({ entidad, entidadId, accion, actor, despues, camposEnviados, id, fecha = new Date() }) => ({
  id,
  app: "trasporti",
  entidad,
  entidadId: String(entidadId),
  accion,
  usuario: quienEs(actor),
  fecha: fecha.toISOString(),
  antes: null,
  despues: pick(despues, CAMPOS[entidad] ?? []),
  detalles: camposEnviados?.length ? { camposEnviados } : null,
});

// ---- Webhook que manda el hub (verificacion de la firma) ----
export const TOLERANCIA_S = 5 * 60;

export const verifyHubSignature = (secret, timestamp, signature, rawBody, nowMs = Date.now()) => {
  if (!secret || !timestamp || !signature || typeof rawBody !== "string") return { ok: false, motivo: "sin_datos" };
  const t = Number(timestamp);
  if (!Number.isFinite(t) || Math.abs(nowMs / 1000 - t) > TOLERANCIA_S) return { ok: false, motivo: "fecha_fuera" };
  const a = Buffer.from(String(signature).trim().toLowerCase());
  const b = Buffer.from(signBody(secret, String(timestamp), rawBody));
  return a.length === b.length && timingSafeEqual(a, b) ? { ok: true } : { ok: false, motivo: "firma_mala" };
};
