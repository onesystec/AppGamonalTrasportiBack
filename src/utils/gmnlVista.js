// Vista de solo lectura dentro de GMNL Logistic (apartado "One Driver Express").
// GMNL firma un pase: base64url({ e: correo, n: nombre, exp: segundos }) + "." + HMAC-SHA256 (base64url) con la clave
// "gmnl-vista:<clave>". Puede traer varias firmas separadas por "." (una por cada clave que GMNL tiene para esta app):
// vale si cualquiera coincide con cualquiera de las claves de aqui (GMNL_VISTA_KEY o las del hub: HUB_WEBHOOK_KEY,
// HUB_EVENTS_KEY, HUB_SYNC_KEY). Con el pase, POST /api/auth/gmnl da una sesion que VE como Admin pero no cambia nada.
// Sin dependencias (solo node:crypto) para poder probarlo sin la base de datos.
import { createHmac, timingSafeEqual } from "node:crypto";

export const PASE_MAX_S = 12 * 60 * 60;
export const SESION_GMNL_S = 8 * 60 * 60;
export const GMNL_USER_ID = "gmnl";

// Recursos Humanos y nominas: no se ven desde GMNL (mismo criterio que en Gamonal Finanzas).
const PREFIJOS_OCULTOS = ["/busta-paga", "/memorandums"];
const METODOS_LECTURA = new Set(["GET", "HEAD", "OPTIONS"]);

export const clavesGmnl = (env = process.env) =>
  [...new Set([env.GMNL_VISTA_KEY, env.HUB_WEBHOOK_KEY, env.HUB_EVENTS_KEY, env.HUB_SYNC_KEY].map((k) => String(k ?? "").trim()).filter((k) => k.length >= 24))];

export const firmaPase = (cuerpo, clave) => createHmac("sha256", `gmnl-vista:${String(clave).trim()}`).update(cuerpo).digest("base64url");

const igual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/** { email, nombre } si el pase es valido y no caduco; null si no. */
export const verificarPase = (pase, claves, ahoraMs = Date.now()) => {
  if (!claves?.length || typeof pase !== "string" || pase.length > 4096) return null;
  const [cuerpo, ...firmas] = pase.split(".");
  if (!cuerpo || firmas.length === 0) return null;
  const buenas = claves.map((k) => firmaPase(cuerpo, k));
  if (!firmas.some((f) => buenas.some((b) => igual(f, b)))) return null;
  let datos;
  try {
    datos = JSON.parse(Buffer.from(cuerpo, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const ahora = ahoraMs / 1000;
  if (!datos || typeof datos.e !== "string" || !datos.e.trim() || typeof datos.exp !== "number") return null;
  if (datos.exp < ahora || datos.exp > ahora + PASE_MAX_S) return null;
  return { email: datos.e.trim().toLowerCase().slice(0, 200), nombre: String(datos.n || datos.e).slice(0, 120) };
};

/** Usuario de la vista GMNL: no esta en la base, ve como el Admin (OWNER) y no puede cambiar nada. */
export const usuarioGmnl = (email = "gmnl") => ({
  id: GMNL_USER_ID,
  gmnl: true,
  nombre: "GMNL",
  apellido: email,
  imagenPerfilKey: null,
  area: "DHL",
  grupo: null,
  cargo: "OWNER",
  rrhhVeServicios: false,
  responsableTipo: null,
  areasPermitidas: [],
  clienteId: null,
  cliente: null,
  clienteModulos: [],
  serviciosDirectos: false,
  clienteAreas: [],
  nivelChofer: null,
  documentosNoTiene: [],
  idioma: "es",
  estado: "ACTIVO",
  correoElectronico: email,
  compartirUbicacion: false,
  gpsRespaldoPermitido: false,
  vehiculoAsignadoId: null,
  vehiculoAsignado: null,
});

/** Motivo para rechazar una peticion de la sesion GMNL, o null si se permite (solo leer, y nada de RRHH ni nominas). */
export const rechazoGmnl = (method, path) => {
  if (!METODOS_LECTURA.has(String(method).toUpperCase())) return "Vista de solo lectura desde GMNL: aqui no se pueden hacer cambios.";
  const p = String(path || "").replace(/^\/api/, "");
  if (PREFIJOS_OCULTOS.some((x) => p === x || p.startsWith(`${x}/`))) return "Recursos Humanos no se ve desde GMNL.";
  return null;
};
