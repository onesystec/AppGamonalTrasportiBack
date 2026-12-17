import { prisma } from "../config/prisma.js";
import { env } from "../config/env.js";
import { AppError } from "../utils/AppError.js";
import { sinDatosDeParada } from "../utils/paradaGiro.js";

// Las paradas de un giro llevan sus datos entre parentesis: no son parte de la direccion (ver paradaGiro.js).
const buildQueryKey = (direccion) => sinDatosDeParada(direccion).toLowerCase();

// Estados de Google Geocoding API que no son un resultado valido. OVER_QUERY_LIMIT/
// UNKNOWN_ERROR pueden ser transitorios (cuota momentanea o hiccup del lado de
// Google); el resto son definitivos para esta direccion.
const NO_RESULT_STATUSES = new Set(["ZERO_RESULTS", "INVALID_REQUEST"]);

// fallbackAddress: si direccion no da resultado (ZERO_RESULTS/INVALID_REQUEST), se
// reintenta una vez con esta (pensado para la ciudad del registro) en vez de fallar
// del todo - pedido explicito del OWNER: prefiere una ubicacion aproximada (centro
// de la ciudad) a perder el servicio entero por una direccion mal cargada. No aplica
// a errores transitorios de Google (cuota, etc.), esos siguen fallando igual que antes.
const fetchFromGoogle = async (direccion, fallbackAddress) => {
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", sinDatosDeParada(direccion));
  // Sesga (no filtra de forma estricta) resultados ambiguos hacia Italia, donde
  // opera la empresa; una direccion claramente en otro pais igual resuelve bien.
  url.searchParams.set("region", "it");
  url.searchParams.set("key", env.GOOGLE_MAPS_API_KEY);

  const response = await fetch(url);

  if (!response.ok) {
    console.error(`[geocoding] Google respondio HTTP ${response.status} para "${direccion}"`);
    throw new AppError(`No se pudo geocodificar la direccion: "${direccion}"`, 422);
  }

  const data = await response.json();

  if (data.status === "OK" && data.results?.length) {
    const [first] = data.results;
    return { lat: first.geometry.location.lat, lng: first.geometry.location.lng, raw: first };
  }

  // Se loguea el status/error_message real (cuota excedida, api key invalida, etc.)
  // para poder diagnosticar en los logs de Render sin adivinar la causa.
  console.error(
    `[geocoding] Google status=${data.status} para "${direccion}"${
      data.error_message ? ` - ${data.error_message}` : ""
    }`
  );

  if (NO_RESULT_STATUSES.has(data.status)) {
    if (fallbackAddress && buildQueryKey(fallbackAddress) !== buildQueryKey(direccion)) {
      console.warn(`[geocoding] Sin resultado para "${direccion}", aproximando con "${fallbackAddress}"`);
      return fetchFromGoogle(fallbackAddress);
    }
    throw new AppError(`No se pudo geocodificar la direccion: "${direccion}"`, 422);
  }

  // OVER_QUERY_LIMIT, REQUEST_DENIED, UNKNOWN_ERROR: problema del lado de Google
  // (cuota, api key, etc.), no de la direccion en si.
  throw new AppError(
    "No se pudo geocodificar la direccion en este momento. Intenta de nuevo en unos minutos.",
    422
  );
};

// Busca en Google y deja la respuesta en la cache.
const fetchAndCache = async (direccion, fallbackAddress) => {
  const queryKey = buildQueryKey(direccion);
  const { lat, lng, raw } = await fetchFromGoogle(direccion, fallbackAddress);

  // Se cachea bajo la queryKey de la direccion ORIGINAL (no la del fallback): la
  // proxima vez que aparezca esta misma direccion mal cargada, devuelve directo la
  // aproximacion cacheada en vez de volver a pegarle a Google.
  await prisma.geocodeCache.upsert({
    where: { queryKey },
    update: { lat, lng, raw, direccion },
    create: { queryKey, direccion, lat, lng, raw },
  });

  return { lat, lng };
};

export const geocodeAddress = async (direccion, fallbackAddress) => {
  const cached = await prisma.geocodeCache.findUnique({ where: { queryKey: buildQueryKey(direccion) } });
  if (cached) return { lat: cached.lat, lng: cached.lng };
  return fetchAndCache(direccion, fallbackAddress);
};

// Como ubico Google una direccion (el texto formateado, ej. "26900 Lodi LO, Italia"), para mostrarselo a quien la escribio antes
// de cargar el servicio. Usa la misma cache que la carga real: no cuesta una consulta extra.
export const geocodePreview = async (direccion, fallbackAddress) => {
  await geocodeAddress(direccion, fallbackAddress);
  const row = await prisma.geocodeCache.findUnique({ where: { queryKey: buildQueryKey(direccion) }, select: { raw: true } });
  return row?.raw?.formatted_address ?? null;
};

// Lo que Google entiende de una direccion: texto formateado, pais (codigo ISO), CAP y localidad. Sin aproximar a la ciudad: si la direccion no existe, falla.
export const geocodeComponents = async (direccion) => {
  await geocodeAddress(direccion);
  const row = await prisma.geocodeCache.findUnique({ where: { queryKey: buildQueryKey(direccion) }, select: { raw: true } });
  const raw = row?.raw;
  if (!raw) return null;
  const parte = (tipo, campo = "short_name") => raw.address_components?.find((c) => c.types?.includes(tipo))?.[campo] ?? null;
  return { formatted: raw.formatted_address ?? null, pais: parte("country"), cap: parte("postal_code"), localidad: parte("locality", "long_name") };
};

// Geocodifica en orden secuencial (respeta el orden de las paradas). fallbackAddress
// (la ciudad del registro) se intenta para cualquier parada que no de resultado, ver
// fetchFromGoogle - si tampoco esa resuelve, recien ahi se interrumpe y propaga el
// error (dato mal cargado que no se puede aproximar ni a nivel ciudad).
// Cada parada es un texto o { direccion, lat?, lng? }: con coordenadas (sugerencia con ubicacion exacta) se usan tal
// cual, sin geocodificar.
export const geocodeStops = async (stopsInput, fallbackAddress) => {
  const items = stopsInput.map((item) => (typeof item === "string" ? { direccion: item } : item));
  const needsLookup = items.filter((i) => i.lat == null || i.lng == null);

  // Una sola consulta a la cache para todas las paradas; las que no estan se piden a Google al mismo tiempo (antes se
  // hacia una por una: con 4 paradas nuevas eran 4 esperas seguidas). El orden de las paradas no cambia.
  const keys = [...new Set(needsLookup.map((i) => buildQueryKey(i.direccion)))];
  const resolved = new Map();
  if (keys.length > 0) {
    const cached = await prisma.geocodeCache.findMany({ where: { queryKey: { in: keys } }, select: { queryKey: true, lat: true, lng: true } });
    for (const c of cached) resolved.set(c.queryKey, { lat: c.lat, lng: c.lng });

    const firstByKey = new Map();
    for (const i of needsLookup) if (!resolved.has(buildQueryKey(i.direccion))) firstByKey.set(buildQueryKey(i.direccion), i.direccion);
    await Promise.all(
      [...firstByKey].map(async ([key, direccion]) => resolved.set(key, await fetchAndCache(direccion, fallbackAddress)))
    );
  }

  return items.map((i) => {
    if (i.lat != null && i.lng != null) return { direccion: i.direccion, lat: i.lat, lng: i.lng };
    const { lat, lng } = resolved.get(buildQueryKey(i.direccion));
    return { direccion: i.direccion, lat, lng };
  });
};
