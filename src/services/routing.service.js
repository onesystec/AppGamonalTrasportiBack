import { env } from "../config/env.js";

const OSRM_TIMEOUT_MS = 8000;

// Varias lineas seguidas en una sola, sin repetir el punto donde una termina y empieza la otra.
const unirLineas = (lineas) => {
  const out = [];
  for (const linea of lineas)
    for (const c of linea) {
      const ultimo = out[out.length - 1];
      if (!ultimo || ultimo[0] !== c[0] || ultimo[1] !== c[1]) out.push(c);
    }
  return out;
};

// Ruta de OSRM (la de siempre: la mas rapida, con peajes si conviene).
const osrmRoute = async (points, { porTramos = false } = {}) => {
  try {
    const coords = points.map((p) => `${p.lng},${p.lat}`).join(";");
    const url = new URL(`/route/v1/driving/${coords}`, env.OSRM_BASE_URL);
    url.searchParams.set("overview", "full");
    url.searchParams.set("geometries", "geojson");
    // Los pasos solo se piden para dibujar cada tramo por separado: traen la linea de cada uno.
    if (porTramos) url.searchParams.set("steps", "true");

    // El servidor publico de OSRM a veces se cuelga: sin limite, el servicio quedaba esperando. Si no responde a tiempo se
    // guarda sin ruta (se puede recalcular despues) en vez de hacer esperar a quien lo carga.
    const response = await fetch(url, { signal: AbortSignal.timeout(OSRM_TIMEOUT_MS) });
    if (!response.ok) return null;

    const data = await response.json();
    if (data.code !== "Ok" || !data.routes?.length) return null;

    const [route] = data.routes;
    return {
      distanciaKm: route.distance / 1000,
      duracionMin: route.duration / 60,
      geometria: route.geometry,
      // Distancia y duracion de cada tramo entre un punto y el siguiente.
      tramos: (route.legs ?? []).map((leg) => ({ distanciaKm: leg.distance / 1000, duracionMin: leg.duration / 60 })),
      ...(porTramos ? { lineas: (route.legs ?? []).map((leg) => unirLineas((leg.steps ?? []).map((s) => s.geometry?.coordinates ?? []))) } : {}),
      motor: "osrm",
      evitoPeajes: false,
    };
  } catch {
    return null;
  }
};

// Caminos posibles entre dos puntos segun OSRM (el primero es el de siempre). Lista vacia si no responde.
const osrmAlternativas = async (a, b) => {
  try {
    const url = new URL(`/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}`, env.OSRM_BASE_URL);
    url.searchParams.set("overview", "full");
    url.searchParams.set("geometries", "geojson");
    url.searchParams.set("alternatives", "3");
    const response = await fetch(url, { signal: AbortSignal.timeout(OSRM_TIMEOUT_MS) });
    if (!response.ok) return [];
    const data = await response.json();
    if (data.code !== "Ok") return [];
    return (data.routes ?? []).map((r) => ({ distanciaKm: r.distance / 1000, duracionMin: r.duration / 60, geometria: r.geometry }));
  } catch {
    return [];
  }
};

// Polyline de Valhalla (precision 6) -> [[lng, lat], ...].
const decodePolyline6 = (encoded) => {
  const coords = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    for (const axis of ["lat", "lng"]) {
      let shift = 0;
      let result = 0;
      let byte;
      do {
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === "lat") lat += delta;
      else lng += delta;
    }
    coords.push([lng / 1e6, lat / 1e6]);
  }
  return coords;
};

const VALHALLA_TIMEOUT_MS = 20000;

// Ruta de Valhalla. Por defecto evita los peajes (use_tolls=0): lo que el chofer declara cuando dice que no uso peaje. Con peajes: true los
// permite (use_tolls=0.5, el valor normal de Valhalla): se usa para rodear el centro de Milan por las tangenciales. Mismo formato que la de
// OSRM, mas "usaPeaje" (Valhalla dice si la ruta que eligio lleva algun peaje: con peajes: false solo pasa si no hay otro camino).
const valhallaRoute = async (points, { peajes = false, porTramos = false } = {}) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VALHALLA_TIMEOUT_MS);
  try {
    const response = await fetch(new URL("/route", env.VALHALLA_BASE_URL), {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "GamonalDriver/1.0" },
      body: JSON.stringify({
        locations: points.map((p) => ({ lat: p.lat, lon: p.lng, type: "break" })),
        costing: "auto",
        costing_options: { auto: { use_tolls: peajes ? 0.5 : 0 } },
        directions_options: { units: "kilometers" },
      }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const { trip } = await response.json();
    if (!trip?.legs?.length) return null;

    const coordinates = [];
    trip.legs.forEach((leg, i) => {
      const shape = decodePolyline6(leg.shape);
      coordinates.push(...(i === 0 ? shape : shape.slice(1)));
    });
    return {
      distanciaKm: trip.summary.length,
      duracionMin: trip.summary.time / 60,
      geometria: { type: "LineString", coordinates },
      tramos: trip.legs.map((leg) => ({ distanciaKm: leg.summary.length, duracionMin: leg.summary.time / 60 })),
      ...(porTramos ? { lineas: trip.legs.map((leg) => decodePolyline6(leg.shape)) } : {}),
      motor: "valhalla",
      evitoPeajes: !peajes,
      usaPeaje: Boolean(trip.summary.has_toll),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

// "La ciudad" de Milan: 5 km alrededor del Duomo, por dentro de las tangenciales. OSRM no conoce el trafico y a veces manda a la furgoneta
// por ahi, que nadie hace. Se mira tramo por tramo:
//  - Con los dos extremos fuera, un tramo con mas de CENTRO_MAX_KM dentro se cambia por un camino que no cruce.
//  - Con un extremo dentro es normal entrar: solo se cambia si otro camino ahorra bastante ciudad sin tardar mucho mas.
const DUOMO = { lat: 45.4642, lng: 9.19 };
const CENTRO_RADIO_KM = 5;
const CENTRO_MAX_KM = 2;
const CENTRO_AHORRO_KM = 4;
const RODEO_MAX_VECES = 1.8;
const RODEO_MAX_TIEMPO = 1.2;
const kmEntre = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((DUOMO.lat * Math.PI) / 180));
export const kmPorElCentro = (coordinates = []) =>
  coordinates.slice(1).reduce((km, [lng, lat], i) => {
    const desde = { lat: coordinates[i][1], lng: coordinates[i][0] };
    return kmEntre(desde, DUOMO) <= CENTRO_RADIO_KM ? km + kmEntre(desde, { lat, lng }) : km;
  }, 0);
const fueraDelCentro = (p) => kmEntre(p, DUOMO) > CENTRO_RADIO_KM;

// Otro camino para el tramo de a hasta b, o null si el que hay esta bien o no hay uno mejor.
const rodeoDelCentro = async (a, b, linea, tramo) => {
  const dentro = kmPorElCentro(linea);
  const cruza = fueraDelCentro(a) && fueraDelCentro(b);
  if (dentro <= (cruza ? CENTRO_MAX_KM : CENTRO_AHORRO_KM)) return null;
  const sirve = (r) =>
    r &&
    r.distanciaKm <= tramo.distanciaKm * RODEO_MAX_VECES &&
    (cruza ? kmPorElCentro(r.geometria.coordinates) <= CENTRO_MAX_KM : dentro - kmPorElCentro(r.geometria.coordinates) >= CENTRO_AHORRO_KM && r.duracionMin <= tramo.duracionMin * RODEO_MAX_TIEMPO);
  // La mas rapida de las alternativas de OSRM que sirven; para rodear del todo, si ninguna sirve, Valhalla.
  const mejor = (await osrmAlternativas(a, b)).filter(sirve).sort((x, y) => x.duracionMin - y.duracionMin)[0];
  if (mejor) return mejor;
  if (!cruza) return null;
  const valhalla = await valhallaRoute([a, b], { peajes: true });
  return sirve(valhalla) ? valhalla : null;
};

// Cambia por un rodeo los tramos de la ruta que cruzan la ciudad. Devuelve la misma ruta si no hay nada que cambiar.
const sinCruzarElCentro = async (route, points, porTramos) => {
  if (kmPorElCentro(route.geometria?.coordinates) <= CENTRO_MAX_KM) return route;
  // Para mirar cada tramo hace falta su linea (con dos puntos es la ruta entera).
  const conLineas = points.length === 2 ? { ...route, lineas: [route.geometria.coordinates] } : porTramos ? route : await osrmRoute(points, { porTramos: true });
  if (!conLineas?.lineas) return route;
  const tramos = [...conLineas.tramos];
  const lineas = [...conLineas.lineas];
  let cambiados = 0;
  for (let i = 0; i < lineas.length; i += 1) {
    const rodeo = await rodeoDelCentro(points[i], points[i + 1], lineas[i], tramos[i]);
    if (!rodeo) continue;
    lineas[i] = rodeo.geometria.coordinates;
    tramos[i] = { distanciaKm: rodeo.distanciaKm, duracionMin: rodeo.duracionMin };
    cambiados += 1;
  }
  if (!cambiados) return route;
  return {
    ...conLineas,
    distanciaKm: tramos.reduce((t, x) => t + x.distanciaKm, 0),
    duracionMin: tramos.reduce((t, x) => t + x.duracionMin, 0),
    geometria: { type: "LineString", coordinates: unirLineas(lineas) },
    tramos,
    lineas: porTramos ? lineas : undefined,
  };
};

// Calcula distancia/duracion/geometria de la ruta que pasa por "points" en orden (points[0] es siempre el deposito). Con
// evitarPeajes la ruta no usa autopistas de pago (si Valhalla no responde, se devuelve la de OSRM con evitoPeajes: false para que quien
// la llama sepa que no se pudo garantizar). Best-effort: los servidores publicos pueden fallar o estar caidos, y eso NO debe bloquear la
// creacion/edicion del servicio - en ese caso se devuelve null y el registro se guarda igual, sin ruta calculada.
// Con porTramos, "lineas" trae la linea de cada tramo (entre un punto y el siguiente).
export const calculateRoute = async (points, { evitarPeajes = false, porTramos = false } = {}) => {
  if (evitarPeajes) {
    const route = await valhallaRoute(points, { porTramos });
    if (route) return route;
  }
  const route = await osrmRoute(points, { porTramos });
  if (!route || evitarPeajes) return route;
  return sinCruzarElCentro(route, points, porTramos);
};

// El servidor publico de OSRM no matchea trazas muy largas en una sola llamada -
// se parte en tandas conservadoras (como el limite de 100 puntos de Google Roads API).
const MATCH_CHUNK_SIZE = 100;

// Radio de busqueda (metros) que se le pasa a cada punto para el matching. No se
// guarda la precision real del GPS del celular, asi que se usa un valor generoso fijo
// en vez de asumir la precision de un GPS de auto con hardware dedicado.
const GPS_MATCH_RADIUS_METERS = 30;

const snapChunk = async (chunk) => {
  if (chunk.length < 2) return chunk;

  try {
    const coords = chunk.map((p) => `${p.lng},${p.lat}`).join(";");
    const timestamps = chunk.map((p) => Math.floor(new Date(p.recordedAt).getTime() / 1000)).join(";");
    const radiuses = chunk.map(() => GPS_MATCH_RADIUS_METERS).join(";");

    const url = new URL(`/match/v1/driving/${coords}`, env.OSRM_BASE_URL);
    url.searchParams.set("overview", "false");
    url.searchParams.set("timestamps", timestamps);
    url.searchParams.set("radiuses", radiuses);

    const response = await fetch(url);
    if (!response.ok) return chunk;

    const data = await response.json();
    if (data.code !== "Ok" || !data.tracepoints) return chunk;

    return data.tracepoints.map((tracepoint, i) =>
      tracepoint?.location
        ? { ...chunk[i], lat: tracepoint.location[1], lng: tracepoint.location[0] }
        : chunk[i]
    );
  } catch {
    return chunk;
  }
};

// Ajusta el recorrido real de un chofer (ver LocationPing) a la calle vehicular mas
// cercana, asi un desvio peatonal (el chofer caminando dentro de una casa o de una
// oficina para entregar) no se ve en el mapa como si fuera parte del trayecto en
// vehiculo. Best-effort y por tanda: si el matching de una tanda falla o no matchea
// algun punto puntual, esos puntos se devuelven tal cual en vez de romper la ruta
// completa.
export const snapPointsToRoad = async (points) => {
  if (points.length < 2) return points;

  const chunks = [];
  for (let i = 0; i < points.length; i += MATCH_CHUNK_SIZE) {
    chunks.push(points.slice(i, i + MATCH_CHUNK_SIZE));
  }

  const snappedChunks = await Promise.all(chunks.map(snapChunk));
  return snappedChunks.flat();
};

// Ruta de OSRM entre dos puntos con el tiempo y los km acumulados en cada punto del trazado (cumMin[i], cumKm[i] para
// geometria.coordinates[i]): sirve para saber en que punto de la ruta se cumple "X minutos manejando". Sin trafico. null si OSRM no responde.
export const routeWithTimeline = async (a, b) => {
  try {
    const url = new URL(`/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}`, env.OSRM_BASE_URL);
    url.searchParams.set("overview", "full");
    url.searchParams.set("geometries", "geojson");
    url.searchParams.set("annotations", "duration,distance");
    const response = await fetch(url, { signal: AbortSignal.timeout(OSRM_TIMEOUT_MS) });
    if (!response.ok) return null;
    const data = await response.json();
    if (data.code !== "Ok" || !data.routes?.length) return null;

    const [route] = data.routes;
    const coords = route.geometry.coordinates;
    const durations = route.legs.flatMap((leg) => leg.annotation?.duration ?? []);
    const distances = route.legs.flatMap((leg) => leg.annotation?.distance ?? []);
    // OSRM da un tramo por cada par de puntos del trazado completo; si por algun motivo no coinciden, se reparte el total segun la longitud.
    const exact = durations.length === coords.length - 1 && distances.length === coords.length - 1;
    const segMeters = exact
      ? distances
      : coords.slice(1).map(([lng, lat], i) => {
          const [pLng, pLat] = coords[i];
          return Math.hypot((lat - pLat) * 111320, (lng - pLng) * 111320 * Math.cos((lat * Math.PI) / 180));
        });
    const totalSeg = segMeters.reduce((sum, m) => sum + m, 0) || 1;
    const segSeconds = exact ? durations : segMeters.map((m) => (m / totalSeg) * route.duration);

    const cumMin = [0];
    const cumKm = [0];
    segSeconds.forEach((s, i) => {
      cumMin.push(cumMin[i] + s / 60);
      cumKm.push(cumKm[i] + segMeters[i] / 1000);
    });
    return { distanciaKm: route.distance / 1000, duracionMin: route.duration / 60, geometria: route.geometry, cumMin, cumKm };
  } catch {
    return null;
  }
};

// Matriz de OSRM: tiempo (min) y distancia (km) desde cada origen hasta cada destino, en una sola consulta.
// { duraciones[i][j], distancias[i][j] } (null donde no hay camino) o null si OSRM no responde.
export const osrmTable = async (sources, destinations) => {
  try {
    const all = [...sources, ...destinations];
    const url = new URL(`/table/v1/driving/${all.map((p) => `${p.lng},${p.lat}`).join(";")}`, env.OSRM_BASE_URL);
    url.searchParams.set("sources", sources.map((_, i) => i).join(";"));
    url.searchParams.set("destinations", destinations.map((_, i) => sources.length + i).join(";"));
    url.searchParams.set("annotations", "duration,distance");
    const response = await fetch(url, { signal: AbortSignal.timeout(OSRM_TIMEOUT_MS) });
    if (!response.ok) return null;
    const data = await response.json();
    if (data.code !== "Ok" || !data.durations || !data.distances) return null;
    return {
      duraciones: data.durations.map((row) => row.map((s) => (s == null ? null : s / 60))),
      distancias: data.distances.map((row) => row.map((m) => (m == null ? null : m / 1000))),
    };
  } catch {
    return null;
  }
};
