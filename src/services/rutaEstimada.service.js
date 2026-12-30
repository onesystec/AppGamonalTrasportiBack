import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { pasosDe } from "../constants/brennero.js";
import { defaultSalidaFor, primeraParada, puntoFijoDeZona, recojoDeclarado, sinEspera, vuelveAlRetiro } from "../constants/salidaPorDefecto.js";
import { WORK_PLACES } from "../constants/workPlaces.js";
import { env } from "../config/env.js";
import { getConfig, setConfig } from "../models/permiso.model.js";
import { findRecordById, updateRecordById } from "../models/record.model.js";
import { AppError } from "../utils/AppError.js";
import { distanceMeters, estimateDriveMinutes } from "../utils/stopDetection.js";
import { findGroupMembers } from "../models/compactado.model.js";
import { wasWorked } from "../utils/workedRecords.js";
import { geocodeAddress } from "./geocoding.service.js";
import { agruparPagos, pagoCompacto, pagoTexto, peajeLabel, peajesEnRuta } from "./peajes.service.js";
import { getTarifario, guardarPeajesRuta } from "./peajesEstimados.service.js";
import { precioPago } from "../utils/peajeTarifa.js";
import { claseDeCategoria } from "../utils/peajeTarifasOficiales.js";
import { calculateRoute } from "./routing.service.js";

// Estimacion del tiempo de un servicio SOLO con sus direcciones, para cuando no hay datos de GPS ni del
// vehiculo ni del celular: hora de retiro + salida, paradas hasta la entrega final y retorno. Es una
// referencia para el revisor (compara lo declarado con lo razonable), no un dato medido, y no cambia el
// pago. El tiempo de OSRM es sin trafico: se le aplica un recargo, mas un tiempo fijo por parada y un
// descanso cada cierto tiempo de conduccion (ver ESTIMATE_* en env.js).
const MIN_MS = 60000;
const RETURN_KEY = "ruta.retorno";

const placeByName = (name) => WORK_PLACES.find((p) => p.nombre === name);
const DEFAULT_RETURN_PLACE = () => placeByName("Lugar de espera Milano");

// "Otros" (Extras Stefania) no tiene zona ni numero que diga de que lugar de espera sale: es el que se elige como salida (Milano o
// Roma), y ahi mismo vuelve. null si la salida no es uno de los lugares de espera.
const chosenWaitingPlace = (record) => {
  if (record.spedizzione !== "EXTRAS_STEFANIA" || record.salidaLat == null || record.salidaLng == null) return null;
  const salida = { lat: record.salidaLat, lng: record.salidaLng };
  return WORK_PLACES.find((p) => p.nombre.startsWith("Lugar de espera") && distanceMeters(p, salida) <= 150) ?? null;
};

// A que lugar de espera vuelve el vehiculo segun el area del servicio.
const areaReturnPlace = (record) => {
  const chosen = chosenWaitingPlace(record);
  if (chosen) return chosen;
  // Roma tiene dos lugares de espera: el de DHL Roma y el de Extras Piazza Roma (Cargo City).
  if (record.extrasPiazzaZona === "ROMA") {
    return record.spedizzione === "DHL" ? placeByName("Lugar de espera Roma") : placeByName("Lugar de espera Roma (Extras Piazza)");
  }
  if (record.aplicativo?.startsWith("ROMA_")) return placeByName("Lugar de espera Roma");
  if (record.extrasPiazzaZona === "MILANO" || record.aplicativo?.startsWith("MILANO_")) {
    return placeByName("Lugar de espera Milano");
  }
  return null;
};

// ------------------------------------------------------------------- direccion de retorno por defecto

// { direccion, lat, lng } o null si no se configuro ninguna.
const readReturnConfig = async () => {
  const value = (await getConfig(RETURN_KEY))?.valor;
  return value?.direccion ? value : null;
};

export const getReturnSettings = async () => {
  const configured = await readReturnConfig();
  const fallback = DEFAULT_RETURN_PLACE();
  return {
    configurada: configured,
    porDefecto: { nombre: fallback.nombre, direccion: fallback.direccion },
  };
};

// direccion vacia/null = quitar la configurada (vuelve a Milano). Se geocodifica; si no se encuentra se
// avisa en vez de guardar una direccion que no se puede ubicar.
export const setReturnSettings = async (direccion) => {
  const text = direccion?.trim();
  if (!text) {
    await setConfig(RETURN_KEY, { direccion: null });
    return getReturnSettings();
  }
  const { lat, lng } = await geocodeAddress(text);
  await setConfig(RETURN_KEY, { direccion: text, lat, lng });
  return getReturnSettings();
};

export const resolveReturn = async (record) => {
  const place = areaReturnPlace(record);
  if (place) return { nombre: place.nombre, direccion: place.direccion, lat: place.lat, lng: place.lng, fuente: "area" };
  const configured = await readReturnConfig();
  if (configured) {
    return { nombre: "la direccion de retorno", direccion: configured.direccion, lat: configured.lat, lng: configured.lng, fuente: "configurada" };
  }
  const fallback = DEFAULT_RETURN_PLACE();
  return { nombre: fallback.nombre, direccion: fallback.direccion, lat: fallback.lat, lng: fallback.lng, fuente: "por defecto" };
};

// ------------------------------------------------------------------- circuito del servicio (o del viaje)

// Todo servicio sale del lugar de espera, pasa por el retiro, entrega y vuelve al lugar de espera:
//   lugar de espera -> retiro -> paradas -> lugar de espera
// Los giros de World Courier ademas vuelven al retiro despues de la ultima parada (ver vuelveAlRetiro): ... -> paradas -> retiro -> lugar de espera.
// En un viaje compacto es UN solo circuito: el vehiculo no vuelve al lugar de espera entre una entrega y la
// siguiente, va directo a la proxima parada y recien despues de la ultima vuelve.
const CIRCUIT_SAME_PLACE_M = 150;
const round1 = (value) => Math.round(value * 10) / 10;
const pointKey = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;
const straightKm = (a, b) => (distanceMeters(a, b) * 1.35) / 1000;

const pickupOf = (record) =>
  record.salidaLat != null && record.salidaLng != null
    ? { direccion: record.salidaDireccion ?? "Salida", lat: record.salidaLat, lng: record.salidaLng }
    : (({ direccion, lat, lng }) => ({ direccion, lat, lng }))(defaultSalidaFor(record));

// Los servicios del circuito: el propio, o todos los del viaje compacto en el orden de las paradas.
const unitOf = async (record) => {
  if (!record.compactadoId) return [record];
  const ids = (await findGroupMembers(record.compactadoId)).map((m) => m.id);
  const members = await Promise.all(ids.map((id) => (id === record.id ? record : findRecordById(id))));
  return members.filter(Boolean);
};

// Desde SIN_ESPERA_DESDE la "base" del circuito es el punto de recojo: se sale de ahi y se vuelve ahi. Antes, el lugar de espera.
const baseDeRecojo = (punto) => ({ nombre: "Punto de recojo", direccion: punto.direccion ?? "Punto de recojo", lat: punto.lat, lng: punto.lng, fuente: "recojo" });
// Base del circuito de un servicio normal (desde SIN_ESPERA_DESDE): el punto fijo de su zona; el retiro entra como parada intermedia (ver circuitPoints).
const baseDeZona = (record) => {
  const p = puntoFijoDeZona(record);
  return { nombre: "Punto de salida de la zona", direccion: p.direccion, lat: p.lat, lng: p.lng, fuente: "zona" };
};
const retiroDe = (record) => (sinEspera(record.fechaServicio) ? recojoDeclarado(record) : pickupOf(record));
const baseDe = async (record) =>
  sinEspera(record.fechaServicio) ? baseDeZona(record) : resolveReturn(record);

const placedStops = (record) =>
  (record.stops ?? []).filter((s) => s.lat != null && s.lng != null).sort((a, b) => a.orden - b.orden);

// Puntos del circuito: base (lugar de espera), retiros distintos (uno solo si todos retiran en el mismo lugar) y
// paradas de todos los servicios en orden. null si alguna parada no esta ubicada en el mapa.
export const circuitPoints = async (members) => {
  // Un anulado (o reprogramado) sin km no se hizo: dentro de un viaje sus paradas no se recorren ni se pagan. Si no se hizo ninguno
  // (o es un servicio suelto) se deja el circuito de todos, que solo sirve para verlo en el mapa.
  const hechos = members.filter(wasWorked);
  const recorridos = hechos.length > 0 ? hechos : members;
  if (recorridos.some((m) => (m.stops ?? []).length === 0 || placedStops(m).length !== m.stops.length)) return null;
  const base = await baseDe(recorridos[0]);
  const retiros = [];
  const vueltas = [];
  const falta = (lista, punto) => !lista.some((r) => distanceMeters(r, punto) <= CIRCUIT_SAME_PLACE_M);
  for (const m of recorridos) {
    const pickup = retiroDe(m);
    // Sin retiro propio, o si es la misma base, no hay tramo hasta ahi: va directo a la primera parada.
    if (!pickup || distanceMeters(base, pickup) <= CIRCUIT_SAME_PLACE_M) continue;
    if (falta(retiros, pickup)) retiros.push(pickup);
    if (vuelveAlRetiro(m) && falta(vueltas, pickup)) vueltas.push(pickup);
  }
  const paradas = recorridos.flatMap(placedStops);
  // "¿Pasa por Brennero?" / "¿Pasa por Frejus?": en un viaje compacto basta con que lo marque uno de sus servicios.
  const pasos = pasosDe({ pasaPorBrennero: recorridos.some((m) => m.pasaPorBrennero), pasaPorFrejus: recorridos.some((m) => m.pasaPorFrejus) });
  return { base, retiros, paradas, pasos, vueltas };
};

// Traspaso entre choferes: cada uno tiene SU circuito, desde la base de su zona y de vuelta a ella.
//  - El que entrega el paquete (servicio original): base -> retiro -> lugar del traspaso -> base.
//  - El que lo recibe (continuacion): base -> lugar del traspaso -> paradas del servicio -> base.
// Hace falta el lugar del traspaso (se guarda en la continuacion); sin el, o si no se ubica en el mapa, no hay circuito.
const driverBase = (driver) => {
  const place =
    driver?.grupo === "ROMA"
      ? driver.area === "EXTRAS_PIAZZA"
        ? placeByName("Lugar de espera Roma (Extras Piazza)")
        : placeByName("Lugar de espera Roma")
      : placeByName("Lugar de espera Milano");
  return { nombre: place.nombre, direccion: place.direccion, lat: place.lat, lng: place.lng, fuente: "zona del chofer" };
};

const ubicar = async (direccion) => {
  const text = direccion?.trim();
  if (!text) return null;
  try {
    const found = await geocodeAddress(text);
    return { direccion: text, lat: found.lat, lng: found.lng };
  } catch {
    return null;
  }
};

// Traspasos hechos con "desde donde va quien recibe" guardado (ver Record.traspasoDesde): cada chofer sale de donde esta, pasa por donde
// recibe o entrega el paquete y vuelve a su punto de salida:
//  - quien lo entrega: salida -> retiro -> lugar del pase -> salida;
//  - quien lo recibe: salida (u otro lugar donde estaba) -> lugar del pase -> paradas -> salida;
//  - quien lo recibe y lo vuelve a pasar: salida -> lugar donde lo recibio -> lugar donde lo paso -> salida.
const esPaseConDesde = (record) => Boolean(record.traspasoDesde || record.continuaciones?.[0]?.traspasoDesde);
const DESDE_FIJOS = ["SALIDA", "ENTREGA"];

const pasePoints = async (record) => {
  const driver = await prisma.user.findUnique({ where: { id: record.driverId }, select: { grupo: true, area: true } });
  const salida = { ...driverBase(driver), nombre: "Punto de salida" };
  const siguiente = record.continuaciones?.[0] ?? null;
  const recibido = record.servicioOrigenId ? await ubicar(record.traspasoLugar) : null;
  const entregado = siguiente ? await ubicar(siguiente.traspasoLugar) : null;
  if ((record.servicioOrigenId && !recibido) || (siguiente && !entregado)) return null;
  if (!siguiente && ((record.stops ?? []).length === 0 || placedStops(record).length !== record.stops.length)) return null;

  let base = salida;
  if (record.traspasoDesde && !DESDE_FIJOS.includes(record.traspasoDesde)) {
    const otro = await ubicar(record.traspasoDesde);
    if (!otro) return null;
    base = { nombre: otro.direccion, direccion: otro.direccion, lat: otro.lat, lng: otro.lng, fuente: "declarado" };
  }
  const retiro = recibido ?? retiroDe(record) ?? pickupOf(record);
  return {
    base,
    fin: salida,
    retiros: distanceMeters(base, retiro) > CIRCUIT_SAME_PLACE_M ? [retiro] : [],
    paradas: entregado ? [entregado] : placedStops(record),
    pasos: [],
  };
};

export const traspasoPoints = async (record) => {
  if (esPaseConDesde(record)) return pasePoints(record);
  const entrega = !record.servicioOrigenId;
  const lugarText = (entrega ? record.continuaciones?.[0]?.traspasoLugar : record.traspasoLugar)?.trim();
  if (!lugarText) return null;
  const driver = await prisma.user.findUnique({ where: { id: record.driverId }, select: { grupo: true, area: true } });
  const base = driverBase(driver);
  let lugar;
  try {
    const found = await geocodeAddress(lugarText);
    lugar = { direccion: lugarText, lat: found.lat, lng: found.lng };
  } catch {
    return null;
  }
  const nuevo = sinEspera(record.fechaServicio);
  if (entrega) {
    if (nuevo) return { base: baseDeRecojo(recojoDeclarado(record) ?? primeraParada(record.stops) ?? pickupOf(record)), retiros: [], paradas: [lugar], pasos: [] };
    const pickup = pickupOf(record);
    return { base, retiros: distanceMeters(base, pickup) > CIRCUIT_SAME_PLACE_M ? [pickup] : [], paradas: [lugar], pasos: [] };
  }
  if ((record.stops ?? []).length === 0 || placedStops(record).length !== record.stops.length) return null;
  // Quien recibe el paquete lo recoge en el lugar del traspaso.
  if (nuevo) return { base: baseDeRecojo(lugar), retiros: [], paradas: placedStops(record), pasos: [] };
  return { base, retiros: distanceMeters(base, lugar) > CIRCUIT_SAME_PLACE_M ? [lugar] : [], paradas: placedStops(record), pasos: [] };
};

// Viaje compacto con un servicio ANULADO y otro RECIBIDO por traspaso (el chofer manejo hasta el lugar del traspaso, el servicio se
// anulo, y alli recibio el paquete de otro chofer en vez de volver al lugar de espera). El recorrido real es:
//   lugar de espera -> retiro del anulado -> lugar del traspaso -> paradas del servicio recibido -> lugar de espera
// El anulado no entrega (su parada no se alcanzo) y el recibido NO sale de la base: sigue desde el lugar donde ya estaba el chofer.
const esAnuladoConRecibido = (members) => members.some((m) => m.servicioOrigenId) && members.some((m) => m.estado === "ANNULLATO");
// Viaje compacto con un traspaso: el de un anulado, o uno en el que el chofer recibio (viniendo de su entrega anterior) o paso un paquete.
export const esViajeConRecibido = (members) => esAnuladoConRecibido(members) || members.some(esPaseConDesde);

const viajeConRecibidoPoints = async (members) => {
  const base = await baseDe(members[0]);
  const retiros = [];
  const paradas = [];
  // Cada servicio recibido: donde se paso el paquete (dato de la continuacion), ya ubicado en el mapa. "fin": la ultima parada de cada uno.
  const lugares = new Map();
  const fin = new Map();
  for (const m of members) {
    const siguiente = m.continuaciones?.[0];
    if (m.servicioOrigenId) {
      const lugar = await ubicar(m.traspasoLugar);
      if (!lugar) return null;
      lugares.set(m.id, lugar);
    }
    let propias = placedStops(m);
    // Quien lo vuelve a pasar no llega a sus paradas: termina donde lo entrego.
    if (siguiente && esPaseConDesde(m)) {
      const entregado = await ubicar(siguiente.traspasoLugar);
      if (!entregado) return null;
      propias = [entregado];
    } else if (m.estado !== "ANNULLATO" && ((m.stops ?? []).length === 0 || propias.length !== m.stops.length)) {
      return null;
    }
    const pickup = m.servicioOrigenId ? null : retiroDe(m);
    if (pickup && distanceMeters(base, pickup) > CIRCUIT_SAME_PLACE_M && !retiros.some((r) => distanceMeters(r, pickup) <= CIRCUIT_SAME_PLACE_M)) retiros.push(pickup);
    // Un anulado no entrego: sus paradas no se recorrieron.
    const recorridas = [...(m.servicioOrigenId ? [lugares.get(m.id)] : []), ...(m.estado !== "ANNULLATO" ? propias : [])];
    paradas.push(...recorridas);
    fin.set(m.id, recorridas.at(-1)?.direccion);
  }
  if (paradas.length === 0) return null;
  return {
    base,
    retiros,
    paradas,
    pasos: [],
    lugares: members.filter((m) => m.servicioOrigenId).map((m) => ({ codigo: m.codigo, lugar: lugares.get(m.id).direccion })),
    // Para repartir un viaje con pases: cada servicio, en orden, hasta su ultima parada.
    cortes: esAnuladoConRecibido(members) ? null : members.map((m) => ({ codigo: m.codigo, hasta: fin.get(m.id) })),
  };
};

// El tramo del circuito del viaje que le toca a un servicio recibido: desde el lugar del traspaso en adelante (no sale de la base).
export const circuitoDeServicio = (record, circuito) => {
  const parte = circuito?.partes?.[record?.codigo];
  if (!parte) return circuito ?? null;
  return {
    ...circuito,
    km: parte.km,
    tramos: parte.tramos,
    base: circuito.base,
    nota: parte.nota,
    esParte: true,
  };
};

// Ruta de ida (base -> retiros -> paradas) y de vuelta (ultima parada -> base). Si el chofer declaro que no uso peaje de ida o de
// vuelta, ese sentido se calcula sin autopistas de pago (sinPeaje). Sin servidor de rutas se estima en linea recta (con un factor), y
// queda marcado.
const routeLegs = async ({ base, retiros, paradas, pasos, vueltas = [], fin = base }, sinPeaje = {}) => {
  // Con Brennero o Frejus, solo la ida pasa por ahi (antes de las paradas del exterior); la vuelta va directo al lugar de espera.
  const ida = [base, ...retiros, ...pasos, ...paradas];
  const vuelta = [paradas[paradas.length - 1], ...vueltas, fin];
  const [idaRoute, backRoute] = await Promise.all([
    calculateRoute(ida, { evitarPeajes: Boolean(sinPeaje.ida) }),
    calculateRoute(vuelta, { evitarPeajes: Boolean(sinPeaje.vuelta) }),
  ]);
  const estimada = !idaRoute || !backRoute;
  // Cada tramo del circuito, en orden: base -> retiro(s) -> paradas -> base (sin ruta, en linea recta con un factor).
  const tramosIda = ida.slice(1).map((to, i) => ({
    km: idaRoute?.tramos?.[i]?.distanciaKm ?? straightKm(ida[i], to),
    min: idaRoute?.tramos?.[i]?.duracionMin ?? estimateDriveMinutes(ida[i], to),
  }));
  const tramosVuelta = vuelta.slice(1).map((to, i) => ({
    km: backRoute?.tramos?.[i]?.distanciaKm ?? straightKm(vuelta[i], to),
    min: backRoute?.tramos?.[i]?.duracionMin ?? estimateDriveMinutes(vuelta[i], to),
  }));
  // Sin parada intermedia la vuelta es un solo tramo: la ruta entera.
  if (vueltas.length === 0 && backRoute) tramosVuelta[0] = { km: backRoute.distanciaKm, min: backRoute.duracionMin };
  return {
    idaKm: idaRoute ? idaRoute.distanciaKm : tramosIda.reduce((sum, t) => sum + t.km, 0),
    idaMin: idaRoute ? idaRoute.duracionMin : tramosIda.reduce((sum, t) => sum + t.min, 0),
    vueltaKm: backRoute ? backRoute.distanciaKm : tramosVuelta.reduce((sum, t) => sum + t.km, 0),
    vueltaMin: backRoute ? backRoute.duracionMin : tramosVuelta.reduce((sum, t) => sum + t.min, 0),
    tramosIda,
    tramosVuelta,
    estimada,
    idaRoute,
    backRoute,
  };
};

// Que dijo el chofer sobre los peajes del circuito: en un viaje compacto se declara en cualquier servicio del viaje.
const sinPeajeOf = (members) => ({
  ida: members.some((m) => m.sinPeajeIda),
  vuelta: members.some((m) => m.sinPeajeVuelta),
});

// Peajes del catalogo por los que pasa cada sentido del circuito, para mostrarlos y para comprobar las rutas "sin peaje".
const peajesDeLegs = async (legs, sinPeaje) => {
  const [ida, vuelta] = await Promise.all([
    legs.idaRoute ? peajesEnRuta(legs.idaRoute.geometria) : [],
    legs.backRoute ? peajesEnRuta(legs.backRoute.geometria) : [],
  ]);
  const pagosIda = agruparPagos(ida);
  const pagosVuelta = agruparPagos(vuelta);
  return {
    // Los pagos completos (con su clave y casetas) para estimar su costo; no se guardan dentro del circuito (ver ensureCircuit).
    estructurados: { ida: pagosIda.map(pagoCompacto), vuelta: pagosVuelta.map(pagoCompacto) },
    // Lo que declaro el chofer (true = no uso peaje) y si la ruta calculada realmente lo evita.
    idaSinPeaje: sinPeaje.ida,
    vueltaSinPeaje: sinPeaje.vuelta,
    idaEvitado: sinPeaje.ida ? Boolean(legs.idaRoute?.evitoPeajes) : null,
    vueltaEvitado: sinPeaje.vuelta ? Boolean(legs.backRoute?.evitoPeajes) : null,
    // Pagos estimados (dos casetas de una misma autopista cerrada = un pago): "Milano Sud -> Bologna Casalecchio".
    ida: pagosIda.slice(0, 8).map(pagoTexto),
    vuelta: pagosVuelta.slice(0, 8).map(pagoTexto),
    idaCantidad: pagosIda.length,
    vueltaCantidad: pagosVuelta.length,
    // Casetas sueltas sin pareja: puede ser una barrera unica (sistema abierto) o falta la otra en el catalogo.
    idaRevisar: pagosIda.some((p) => p.tipo === "BARRERA_UNICA"),
    vueltaRevisar: pagosVuelta.some((p) => p.tipo === "BARRERA_UNICA"),
  };
};

// Circuito planificado del servicio o, si va en un viaje compacto, de todo el viaje (se guarda en el servicio
// principal, columna "circuito"). Se recalcula solo si cambiaron los puntos (firma). null si no se puede (traspaso
// entre choferes, paradas sin ubicar). Es la referencia para validar los km y las horas que declara el chofer.
export const ensureCircuit = async (recordId, { force = false } = {}) => {
  const record = await findRecordById(recordId);
  if (!record) return null;
  const traspaso = Boolean(record.servicioOrigenId || record.continuaciones?.length);
  // Viaje con un anulado y un servicio recibido: un solo circuito del viaje (ver viajeConRecibidoPoints).
  const unidad = record.compactadoId ? await unitOf(record) : null;
  const viajeRecibido = Boolean(unidad && esViajeConRecibido(unidad));
  // Un servicio con traspaso dentro de un viaje compacto no tiene circuito propio.
  if (traspaso && record.compactadoId && !viajeRecibido) return null;
  const members = viajeRecibido ? unidad : traspaso ? [record] : (unidad ?? (await unitOf(record)));
  if (!viajeRecibido && !traspaso && members.some((m) => m.servicioOrigenId || m.continuaciones?.length)) return null;
  const points = viajeRecibido ? await viajeConRecibidoPoints(members) : traspaso ? await traspasoPoints(record) : await circuitPoints(members);
  if (!points) {
    // Sin lugar del traspaso (o sin ubicarlo) no hay circuito: se borra el que hubiera de antes del traspaso (era el del servicio entero).
    if (traspaso && (record.circuito || record.circuitoKm != null)) {
      await updateRecordById(record.id, { circuito: Prisma.DbNull, circuitoKm: null, circuitoMin: null, circuitoKmBase: null, circuitoMinBase: null });
    }
    return null;
  }

  const holder = members[0];
  const sinPeaje = sinPeajeOf(members);
  // Los peajes declarados entran en la firma: si el chofer cambia lo que declaro, el circuito se vuelve a calcular.
  const vueltas = points.vueltas ?? [];
  const firma = [points.base, ...points.retiros, ...points.paradas, ...vueltas, ...(points.fin ? [points.fin] : [])].map(pointKey).join("|") + `|peaje:${sinPeaje.ida ? 1 : 0}${sinPeaje.vuelta ? 1 : 0}` + points.pasos.map((p) => `|${p.clave}`).join("");
  // "idaRevisar" distingue el formato actual de los peajes (pagos) del anterior (casetas sueltas): los viejos se recalculan.
  // "rodeo" marca los calculados evitando la ciudad tramo por tramo: los de antes se rehacen solo si el servicio sigue en suspenso (los ya
  // hechos conservan sus km).
  const rutaAlDia = holder.circuito?.rodeo || holder.estado !== "IN_SOSPESO";
  if (!force && rutaAlDia && holder.circuito?.firma === firma && holder.circuito.tramos && holder.circuito.peajes && "idaRevisar" in holder.circuito.peajes && holder.circuitoKmBase != null) {
    return holder.circuito;
  }

  const legs = await routeLegs(points, sinPeaje);
  // Base de pago: el mismo circuito por la ruta estandar (con peajes), sin mirar lo que declaro el chofer. Solo hace falta otro calculo si declaro "sin peaje".
  const legsBase = sinPeaje.ida || sinPeaje.vuelta ? await routeLegs(points, {}) : legs;
  const { estructurados: pagosRuta, ...peajesLegs } = await peajesDeLegs(legs, sinPeaje);
  const circuito = {
    rodeo: true,
    km: round1(legs.idaKm + legs.vueltaKm),
    idaKm: round1(legs.idaKm),
    idaMin: Math.round(legs.idaMin),
    vueltaKm: round1(legs.vueltaKm),
    vueltaMin: Math.round(legs.vueltaMin),
    base: { nombre: points.base.nombre, direccion: points.base.direccion },
    // Los tramos del circuito, en orden, para verificar la ruta: lugar de espera -> retiro -> paradas -> lugar de espera.
    tramos: [
      ...[...points.retiros, ...points.pasos, ...points.paradas].map((to, i, all) => ({
        desde: i === 0 ? points.base.nombre : all[i - 1].direccion,
        hasta: to.direccion,
        km: round1(legs.tramosIda[i].km),
        min: Math.round(legs.tramosIda[i].min),
      })),
      ...[...vueltas, points.fin ?? points.base].map((to, i, all) => ({
        desde: i === 0 ? points.paradas[points.paradas.length - 1].direccion : vueltas[i - 1].direccion,
        hasta: i === all.length - 1 ? to.nombre : to.direccion,
        km: round1(legs.tramosVuelta[i].km),
        min: Math.round(legs.tramosVuelta[i].min),
      })),
    ],
    retiros: points.retiros.map((p) => p.direccion),
    paradas: points.paradas.map((p) => p.direccion ?? null),
    servicios: members.map((m) => m.codigo),
    viaje: viajeRecibido ? "ANULADO_Y_RECIBIDO" : undefined,
    firma,
    peajes: peajesLegs,
    fuente: legs.estimada ? "estimada" : "ruta",
    calculadaAt: new Date().toISOString(),
  };
  // El total es la suma de los tramos que se muestran (asi lo que se ve en pantalla siempre suma).
  circuito.km = round1(circuito.tramos.reduce((sum, t) => sum + t.km, 0));
  // Del servicio recibido, solo lo que le toca: desde el lugar del traspaso (donde ya estaba el chofer) hasta volver al lugar de espera.
  if (viajeRecibido && points.cortes) {
    // Cada servicio hace desde donde termino el anterior hasta su ultima parada; el ultimo, ademas, la vuelta.
    circuito.partes = {};
    let desde = 0;
    points.cortes.forEach(({ codigo, hasta }, n) => {
      const ultimo = n === points.cortes.length - 1;
      const llega = circuito.tramos.findIndex((t, i) => i >= desde && t.hasta === hasta);
      const corte = ultimo ? circuito.tramos.length : llega + 1;
      if (!ultimo && llega === -1) return;
      const tramos = circuito.tramos.slice(desde, corte);
      circuito.partes[codigo] = { km: round1(tramos.reduce((sum, t) => sum + t.km, 0)), tramos, nota: "Parte de un viaje con paso de paquete." };
      desde = corte;
    });
  } else if (viajeRecibido) {
    circuito.partes = {};
    for (const { codigo, lugar } of points.lugares) {
      const i = circuito.tramos.findIndex((t) => t.hasta === lugar);
      if (i === -1) continue;
      const tramos = circuito.tramos.slice(i + 1);
      circuito.partes[codigo] = {
        km: round1(tramos.reduce((sum, t) => sum + t.km, 0)),
        tramos,
        nota: `Sale desde ${lugar}, donde el chofer ya estaba (venia de un servicio anulado): no sale del lugar de espera.`,
      };
    }
  }
  circuito.base = {
    km: round1([...legsBase.tramosIda, ...legsBase.tramosVuelta].reduce((sum, t) => sum + round1(t.km), 0)),
    min: Math.round(legsBase.idaMin) + Math.round(legsBase.vueltaMin),
  };
  await updateRecordById(holder.id, {
    circuito,
    circuitoKm: circuito.km,
    circuitoMin: circuito.idaMin + circuito.vueltaMin,
    circuitoKmBase: circuito.base.km,
    circuitoMinBase: circuito.base.min,
  });
  // Peajes de la ruta planificada: respaldo para estimar el costo (los del GPS, si ya estan, son mas fieles y no se pisan).
  if (holder.peajesRuta?.fuente !== "GPS") await guardarPeajesRuta(holder.id, { fuente: "RUTA", ...pagosRuta });
  // El servicio recibido ya no tiene circuito propio (el viejo salia de la base y quedaba desactualizado): lo cubre el del viaje.
  if (viajeRecibido) {
    for (const m of members.filter((x) => x.id !== holder.id && (x.circuito || x.circuitoKm != null))) {
      await updateRecordById(m.id, { circuito: Prisma.DbNull, circuitoKm: null, circuitoMin: null, circuitoKmBase: null, circuitoMinBase: null });
    }
  }
  return circuito;
};

// Al anular (o reabrir) un servicio de un viaje compacto cambian las paradas del viaje: su circuito se vuelve a calcular.
export const recalcularViajes = async (recordIds) => {
  try {
    const filas = await prisma.record.findMany({ where: { id: { in: recordIds }, compactadoId: { not: null } }, select: { id: true, compactadoId: true } });
    for (const id of new Map(filas.map((f) => [f.compactadoId, f.id])).values()) await ensureCircuitSafe(id);
  } catch (err) {
    console.error("No se pudo recalcular el viaje compacto:", err.message);
  }
};

// Igual, sin romper nunca el flujo que lo llama.
export const ensureCircuitSafe = (recordId, options) =>
  ensureCircuit(recordId, options).catch((err) => {
    console.error("No se pudo calcular el circuito del servicio:", err.message);
    return null;
  });

// Tiempos de un servicio para planificar la salida (o la llegada) de una reprogramacion, con las mismas reglas que la
// estimacion de arriba: tiempo de ruta x recargo de trafico, minutos fijos por parada y un descanso cada cierto tiempo de
// conduccion. Con la ETA devuelve a que hora conviene salir; con la salida, a que hora llegaria. null si no hay circuito.
export const planTiming = async (recordId, { eta = null, salida = null } = {}) => {
  const circuito = await ensureCircuit(recordId);
  const record = await findRecordById(recordId);
  if (!circuito || !record) return null;
  const factor = env.ESTIMATE_TRAFFIC_FACTOR;
  const idaMin = Math.round(circuito.idaMin * factor);
  const vueltaMin = Math.round(circuito.vueltaMin * factor);
  const paradasMin = (record.stops?.length ?? 1) * env.ESTIMATE_STOP_MIN;
  const descansosIdaMin = Math.floor(idaMin / env.ESTIMATE_BREAK_EVERY_MIN) * env.ESTIMATE_BREAK_MIN;
  const hastaEntregaMin = idaMin + paradasMin + descansosIdaMin;
  const descansosTotalMin = Math.floor((idaMin + vueltaMin) / env.ESTIMATE_BREAK_EVERY_MIN) * env.ESTIMATE_BREAK_MIN;
  const salidaMs = salida ? new Date(salida).getTime() : eta ? new Date(eta).getTime() - hastaEntregaMin * MIN_MS : null;
  const etaMs = eta ? new Date(eta).getTime() : salidaMs != null ? salidaMs + hastaEntregaMin * MIN_MS : null;
  return {
    salidaAt: salidaMs != null ? new Date(salidaMs).toISOString() : null,
    etaAt: etaMs != null ? new Date(etaMs).toISOString() : null,
    finEstimadoAt: etaMs != null ? new Date(etaMs + (vueltaMin + descansosTotalMin - descansosIdaMin) * MIN_MS).toISOString() : null,
    conduccionIdaMin: idaMin,
    conduccionVueltaMin: vueltaMin,
    paradasMin,
    descansosIdaMin,
    hastaEntregaMin,
    factorTrafico: factor,
    descansoCadaMin: env.ESTIMATE_BREAK_EVERY_MIN,
    descansoMin: env.ESTIMATE_BREAK_MIN,
    circuitoKm: circuito.km,
    rutaFuente: circuito.fuente === "estimada" ? "estimada" : "ruta",
  };
};

export const computeEstimacionForRecord = async (recordId) => {
  const record = await findRecordById(recordId);
  if (!record) throw new AppError("Registro no encontrado", 404);
  if (record.servicioOrigenId || record.continuaciones?.length) {
    throw new AppError("Un servicio traspasado entre choferes no se puede estimar por ruta", 409);
  }

  const members = await unitOf(record);
  const points = await circuitPoints(members);
  if (!points) throw new AppError("El servicio no tiene paradas ubicadas en el mapa", 409);
  const circuito = await ensureCircuit(recordId);

  const factor = env.ESTIMATE_TRAFFIC_FACTOR;
  const paradas = points.paradas;
  const lastStop = paradas[paradas.length - 1];
  const retorno = points.base;

  const idaMin = Math.round(circuito.idaMin * factor);
  const vueltaMin = Math.round(circuito.vueltaMin * factor);
  const paradasMin = paradas.length * env.ESTIMATE_STOP_MIN;
  const descansosHastaUltima = Math.floor(idaMin / env.ESTIMATE_BREAK_EVERY_MIN) * env.ESTIMATE_BREAK_MIN;
  const descansosMin = Math.floor((idaMin + vueltaMin) / env.ESTIMATE_BREAK_EVERY_MIN) * env.ESTIMATE_BREAK_MIN;

  // Hora de salida del lugar de espera: la "Fecha retiro" cargada; si falta, se deduce hacia atras desde la ETA (maximo
  // de entrega) del ultimo servicio del viaje.
  const lastMember = members[members.length - 1];
  const holder = members[0];
  let inicioMs = holder.fechaRetiro ? new Date(holder.fechaRetiro).getTime() : null;
  const inicioInferido = inicioMs == null;
  if (inicioMs == null) {
    if (!lastMember.eta) throw new AppError("El servicio no tiene hora de retiro ni ETA para estimar", 409);
    inicioMs = new Date(lastMember.eta).getTime() - (idaMin + paradasMin + descansosHastaUltima) * MIN_MS;
  }

  const ultimaEntregaMs = inicioMs + (idaMin + paradasMin + descansosHastaUltima) * MIN_MS;
  const finMs = ultimaEntregaMs + (vueltaMin + (descansosMin - descansosHastaUltima)) * MIN_MS;

  const result = {
    calculadaAt: new Date().toISOString(),
    inicioAt: new Date(inicioMs).toISOString(),
    inicioInferido,
    // Circuito completo: sale del lugar de espera, retira, entrega todas las paradas (en un viaje compacto, sin volver
    // entre una y otra) y vuelve.
    salida: retorno.nombre ?? retorno.direccion,
    retiros: points.retiros.map((p) => p.direccion),
    viaje: members.length > 1 ? members.map((m) => m.codigo) : null,
    destinoFinal: lastStop.direccion ?? lastMember.destinazione ?? null,
    paradas: paradas.length,
    ultimaEntregaAt: new Date(ultimaEntregaMs).toISOString(),
    finEstimadoAt: new Date(finMs).toISOString(),
    totalMin: Math.round((finMs - inicioMs) / MIN_MS),
    conduccionIdaMin: idaMin,
    conduccionVueltaMin: vueltaMin,
    paradasMin,
    descansosMin,
    distanciaIdaKm: Math.round(circuito.idaKm),
    circuitoKm: circuito.km,
    retorno: { direccion: retorno.direccion, nombre: retorno.nombre, fuente: retorno.fuente },
    factorTrafico: factor,
    minPorParada: env.ESTIMATE_STOP_MIN,
    descansoCadaMin: env.ESTIMATE_BREAK_EVERY_MIN,
    descansoMin: env.ESTIMATE_BREAK_MIN,
    rutaFuente: circuito.fuente === "estimada" ? "estimada" : "ruta",
  };
  await updateRecordById(record.id, { estimacionRuta: result });
  return result;
};

// Todo lo que hace falta para dibujar el circuito en un mapa y comprobar que es correcto: los puntos en orden (salida,
// retiro, paradas, regreso), el recorrido por calles y el detalle de km de cada tramo.
export const getCircuitMapData = async (recordId, { recalcular = false, conPrecios = true } = {}) => {
  // recalcular (solo el Admin lo pide, ver el controlador): vuelve a calcular el circuito guardado con el calculo de rutas actual.
  const circuito = await ensureCircuit(recordId, { force: recalcular });
  if (!circuito) return null;
  const record = await findRecordById(recordId);
  const members = await unitOf(record);
  const points = members.length > 1 && esViajeConRecibido(members)
    ? await viajeConRecibidoPoints(members)
    : members.length === 1 && esPaseConDesde(members[0]) ? await pasePoints(members[0]) : await circuitPoints(members);
  if (!points) return null;
  const final = points.fin ?? points.base;
  const sinPeaje = sinPeajeOf(members);
  const ida = [points.base, ...points.retiros, ...points.pasos, ...points.paradas];
  const last = points.paradas[points.paradas.length - 1];
  const vuelta = [last, ...(points.vueltas ?? []), final];
  const [idaRoute, backRoute] = await Promise.all([
    calculateRoute(ida, { evitarPeajes: sinPeaje.ida, porTramos: true }),
    calculateRoute(vuelta, { evitarPeajes: sinPeaje.vuelta, porTramos: true }),
  ]);
  // La linea de cada tramo entre un punto y el siguiente, para resaltarlo en el mapa (sin ruta, en linea recta).
  const lineas = (route, puntos) => puntos.slice(1).map((to, i) => route?.lineas?.[i] ?? [[puntos[i].lng, puntos[i].lat], [to.lng, to.lat]]);
  const [peajesIda, peajesVuelta, tarifario] = await Promise.all([
    idaRoute ? peajesEnRuta(idaRoute.geometria) : [],
    backRoute ? peajesEnRuta(backRoute.geometria) : [],
    conPrecios ? getTarifario().catch(() => null) : null,
  ]);
  const clase = claseDeCategoria(record.vehicle?.categoria);
  const ruta = (tipo, route, sin, peajes) => ({
    tipo,
    // El chofer declaro que no uso peaje en este sentido y la ruta dibujada lo evita (si no se pudo evitar, "evitado" es false).
    sinPeaje: sin,
    evitado: sin ? Boolean(route?.evitoPeajes) : null,
    geometria: route?.geometria ?? null,
    peajes: peajes.map((p) => ({ id: p.id, nombre: peajeLabel(p), operador: p.operador, tipo: p.tipo, lat: p.lat, lng: p.lng })),
    // Cuantos pagos son (entrada + salida = 1): ver agruparPagos.
    // Cada pago con su precio aproximado (ver utils/peajeTarifa.js): { eur, base, n }.
    pagos: agruparPagos(peajes).map((pago) => (conPrecios ? { ...pago, precio: precioPago(pagoCompacto(pago), tarifario, clase) } : pago)),
  });
  return {
    circuito,
    puntos: [
      { tipo: "SALIDA", nombre: points.base.nombre ?? "Lugar de espera", lat: points.base.lat, lng: points.base.lng },
      ...points.retiros.map((p) => ({ tipo: "RETIRO", nombre: p.direccion, lat: p.lat, lng: p.lng })),
      ...points.pasos.map((p) => ({ tipo: "PASO", nombre: p.direccion, lat: p.lat, lng: p.lng })),
      ...points.paradas.map((p) => ({ tipo: "PARADA", nombre: p.direccion ?? "Parada", lat: p.lat, lng: p.lng })),
      // La vuelta al retiro de un giro va como regreso (no como parada): la llegada se sigue midiendo en la ultima parada.
      ...(points.vueltas ?? []).map((p) => ({ tipo: "REGRESO", nombre: p.direccion, lat: p.lat, lng: p.lng })),
      { tipo: "REGRESO", nombre: final.nombre ?? "Lugar de espera", lat: final.lat, lng: final.lng },
    ],
    // Km de la ruta dibujada, ida y vuelta: lo que se sugiere al escribir los km del servicio.
    km: idaRoute && backRoute ? Math.round((idaRoute.distanciaKm + backRoute.distanciaKm) * 10) / 10 : null,
    // tramos[i] va de puntos[i] a puntos[i + 1].
    tramos: [...lineas(idaRoute, ida), ...lineas(backRoute, vuelta)],
    // Ida y vuelta por separado: cada una con su propia ruta (con o sin peaje) y los peajes que cruza.
    rutas: [ruta("IDA", idaRoute, sinPeaje.ida, peajesIda), ruta("VUELTA", backRoute, sinPeaje.vuelta, peajesVuelta)],
    geometria:
      idaRoute?.geometria && backRoute?.geometria
        ? { type: "LineString", coordinates: [...idaRoute.geometria.coordinates, ...backRoute.geometria.coordinates] }
        : (idaRoute?.geometria ?? null),
  };
};
