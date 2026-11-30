import { env } from "../config/env.js";
import { hubConfigured, hubPositionsUrl, mapHubPositions } from "../utils/hubPositions.js";

// Posiciones de los vehiculos desde el hub GMNL Logistic (solo lectura). Es opcional: solo se usa si HUB_URL y
// HUB_API_KEY estan definidos; si no, todo sigue con Velocity Fleet como siempre (ver velocityFleet.service.js).
const CACHE_MS = 20 * 1000;
const TIMEOUT_MS = 8 * 1000;
let cached = null;
let cachedAt = 0;

export const hubEnabled = () => hubConfigured(env.HUB_URL, env.HUB_API_KEY);

export const getHubPositions = async () => {
  if (cached && Date.now() - cachedAt < CACHE_MS) return cached;
  const res = await fetch(hubPositionsUrl(env.HUB_URL), {
    headers: { "X-Integration-Key": env.HUB_API_KEY, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`el hub respondio ${res.status}`);
  cached = mapHubPositions(await res.json());
  cachedAt = Date.now();
  return cached;
};
