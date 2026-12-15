import { env } from "../config/env.js";
import { AppError } from "../utils/AppError.js";

// Eventos de conduccion y telecamaras rojas ("posibles multas") de OneTrack, con SU segunda API key (permisos `incidents` y
// `camera_fines`; ver https://onesystemback-production.up.railway.app/v1/docs). Es un cliente aparte del de onesystec.service.js: otra clave,
// y sus datos se usan solo para esas dos secciones (nunca se suman a los totales de la otra API). Solo lectura. Limite de la API: 120
// peticiones por minuto por clave, por eso hay cache. La clave sale de ONETRACK_EVENTS_API_KEY; nunca se escribe ni se loguea.
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const TIMEOUT_MS = 25000;
const MAX_RANGE_MS = 31 * DAY_MS;
const VEHICLES_TTL_MS = HOUR_MS;
const EVENTS_TTL_MS = 10 * 60 * 1000;

export const isOnetrackEventsConfigured = () => Boolean(env.ONETRACK_EVENTS_API_KEY);

const normalizePlate = (plate) => plate?.replace(/\s+/g, "").toUpperCase() ?? "";
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

const request = async (path) => {
  if (!isOnetrackEventsConfigured()) throw new AppError("Los eventos de conduccion no estan configurados", 503);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${env.ONETRACK_EVENTS_BASE_URL.replace(/\/+$/, "")}${path}`, {
      headers: { Authorization: `Bearer ${env.ONETRACK_EVENTS_API_KEY}` },
      signal: controller.signal,
    });
    if (!res.ok) throw new AppError(`OneTrack respondio con error (${res.status})`, 502);
    return await res.json();
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("No se pudieron consultar los eventos de conduccion", 502);
  } finally {
    clearTimeout(timer);
  }
};

const cache = new Map();
const cached = async (key, ttlMs, load) => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  // Sin esto el mapa crece con cada rango consultado: se limpia lo vencido cuando pasa de cierto tamano.
  if (cache.size > 200) for (const [k, v] of cache) if (Date.now() - v.at > ttlMs) cache.delete(k);
  return value;
};

// id de OneTrack (de ESTA clave) de un vehiculo por su patente, o null si no esta.
const findVehicleId = async (plate) => {
  const vehicles = await cached("vehicles", VEHICLES_TTL_MS, () => request("/v1/vehicles"));
  const list = Array.isArray(vehicles) ? vehicles : (vehicles.vehicles ?? []);
  return list.find((v) => normalizePlate(v.plate) === normalizePlate(plate))?.id ?? null;
};

// Eventos y pasos por telecamaras rojas de un vehiculo (por patente) entre dos instantes, en tramos de hasta 31 dias.
// Devuelve { incidents: [{ type, ts, lat, lng, speedKmh, fromSpeedKmh, turnAngleDeg, speedLimitKmh }], fines: [{ ts, name, limitKmh, speedKmh,
// overByKmh, lat, lng }], truncated } o null si la patente no esta en OneTrack. Lanza si la API no responde.
export const getVehicleEvents = async (plate, fromMs, toMs) => {
  const id = await findVehicleId(plate);
  if (!id) return null;
  const incidents = [];
  const fines = [];
  let truncated = false;
  for (let start = fromMs; start < toMs; start += MAX_RANGE_MS) {
    const end = Math.min(start + MAX_RANGE_MS, toMs);
    const query = `from=${encodeURIComponent(iso(start))}&to=${encodeURIComponent(iso(end))}`;
    const [inc, cam] = await Promise.all([
      cached(`inc:${id}:${query}`, EVENTS_TTL_MS, () => request(`/v1/vehicles/${encodeURIComponent(id)}/incidents?${query}`)),
      cached(`fin:${id}:${query}`, EVENTS_TTL_MS, () => request(`/v1/vehicles/${encodeURIComponent(id)}/speed-camera-fines?${query}`)),
    ]);
    incidents.push(...(inc.incidents ?? []));
    fines.push(...(cam.fines ?? []));
    truncated ||= Boolean(inc.truncated || cam.truncated);
  }
  return { incidents, fines, truncated };
};

// Tolerancia del radar en Italia: 5 km/h hasta 100 km/h de limite y 5% por encima. La velocidad de OneTrack es la del GPS (no la del radar), asi
// que es una aproximacion: por eso se llama "posible" multa.
export const superaTolerancia = ({ limitKmh, speedKmh }) =>
  speedKmh - limitKmh > (limitKmh <= 100 ? 5 : limitKmh * 0.05);
