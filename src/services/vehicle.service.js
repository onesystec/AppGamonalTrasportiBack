import { randomUUID } from "node:crypto";
import { sincronizzaAperti } from "./collegamentoInvio.service.js";
import {
  createVehicle as createVehicleRecord,
  deleteVehicleById,
  driverCanSeeVehicle,
  findVehicleById,
  findVehicleIdsAndTargas,
  setVehiclesMostrarEnMapa, setVehiclesVisibleCliente,
  findVehiclesWithDrivers,
  updateVehicleById,
} from "../models/vehicle.model.js";
import { avisarEntradaAreaC, forgetAreaCEntry, trackAreaCEntry } from "./areaCAvisos.service.js";
import { getOfficeScope } from "./notificationScope.service.js";
import { currentServicesByVehicle, evaluateMatch, loadCandidates } from "./mancatoMatching.service.js";
import { findUserNamesByIds } from "../models/user.model.js";
import { sendPushToUserIds } from "./pushNotification.service.js";
import {
  createMantenimiento,
  deleteMantenimientoById,
  findMantenimientoById,
  findMantenimientosByVehicleId,
} from "../models/mantenimiento.model.js";
import {
  createAreaCEntry,
  deleteAreaCEntriesByIds,
  deleteAreaCEntryById,
  findAllEntries,
  findDiscardedEntriesOlderThan,
  findEntryById,
  findTodayEntryForVehicle,
  findUnpaidEntries,
  findUnpaidEntriesOlderThan,
  updateEntryById,
} from "../models/areaCEntry.model.js";
import {
  createSpeedingEvent,
  deleteSpeedingEventsOlderThan,
  findEventsForDriver,
  findEventsForVehicle,
  findEventsInRange,
  findRecentEventForVehicle,
  summarizeEventsByDay,
  summarizeEventsByVehicle,
} from "../models/speedingEvent.model.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { buildLocalDateRange } from "../utils/dateRange.js";
import { geocodeAddress } from "./geocoding.service.js";
import { calculateRoute } from "./routing.service.js";
import { deleteObject, getSignedUrlForKey, uploadObject } from "./storage.service.js";
import { getVehicleLivePositions } from "./velocityFleet.service.js";
import { findOnesystecVehicleIdByPlate, getOnesystecLivePositions, listOnesystecVehicles, isOnesystecConfigured } from "./onesystec.service.js";
import { syncVehicleKm } from "./vehicleKm.service.js";
import { choferHabitualDeVehiculo } from "./cronologiaVehicular.service.js";
import { compressImage } from "../utils/imageProcessor.js";
import { pointInPolygon } from "../utils/pointInPolygon.js";
import { AppError } from "../utils/AppError.js";
import { romeDay } from "../utils/romeTime.js";
import { camposDelHubCambiados, flotaDesdeHub } from "../utils/hubSync.js";

// GMNL Logistic es la fuente principal de la flota cuando la sincronizacion esta encendida (HUB_SYNC=1, ver hubSync.service.js).
const flotaEnGmnl = () => flotaDesdeHub(env);
const EN_GMNL = "Los vehiculos se gestionan en GMNL Logistic";
// Vehiculo enlazado con GMNL que tiene odometro alla: sus km de uso (odometro y proximo service) los manda GMNL. Los km de cada servicio no dependen de esto.
const kmEnGmnl = (vehicle) => flotaEnGmnl() && vehicle.hubId != null && vehicle.kmGmnl === true;

const FILE_FIELDS = ["imagen", "libreto", "assicurazione"];

// Mismo poligono que dibuja el Mapa en el front (src/lib/geo/milanoZones.json,
// copiado aca) - fs.readFileSync en vez de "import ... with { type: 'json' }" porque
// ese import necesita Node 20.10+ y package.json declara engines >=18.
const MILANO_ZONES = JSON.parse(
  readFileSync(fileURLToPath(new URL("../constants/milanoZones.json", import.meta.url)), "utf-8")
);
const AREA_C_PATH = MILANO_ZONES.areaC;

// imagen se comprime con Sharp igual que en documentos; libreto/assicurazione ya vienen
// validados como PDF por vehicleUpload.js y se suben tal cual.
const uploadVehicleFile = async (file, field, vehicleId) => {
  if (!file) return null;

  const { buffer, contentType, ext } =
    field === "imagen"
      ? { buffer: await compressImage(file.buffer), contentType: "image/webp", ext: "webp" }
      : { buffer: file.buffer, contentType: "application/pdf", ext: "pdf" };

  const key = `vehiculos/${vehicleId}/${field}-${Date.now()}-${randomUUID()}.${ext}`;
  await uploadObject(key, buffer, contentType);
  return key;
};

// El bucket es privado: la respuesta siempre lleva URLs firmadas frescas, nunca las keys internas.
const toResponse = async (vehicle) => ({
  id: vehicle.id,
  targa: vehicle.targa,
  modelo: vehicle.modelo,
  imagenUrl: vehicle.imagenKey ? await getSignedUrlForKey(vehicle.imagenKey) : null,
  libretoUrl: vehicle.libretoKey ? await getSignedUrlForKey(vehicle.libretoKey) : null,
  assicurazioneUrl: vehicle.assicurazioneKey ? await getSignedUrlForKey(vehicle.assicurazioneKey) : null,
  bolloUrl: vehicle.bolloKey ? await getSignedUrlForKey(vehicle.bolloKey) : null,
  otroDocUrl: vehicle.otroDocKey ? await getSignedUrlForKey(vehicle.otroDocKey) : null,
  bolloVence: vehicle.bolloVence ? vehicle.bolloVence.toISOString().slice(0, 10) : null,
  otroDocVence: vehicle.otroDocVence ? vehicle.otroDocVence.toISOString().slice(0, 10) : null,
  // Ficha que llega de GMNL Logistic (solo lectura aqui).
  marca: vehicle.marca ?? null,
  tipo: vehicle.tipo ?? null,
  anio: vehicle.anio ?? null,
  vin: vehicle.vin ?? null,
  codigo: vehicle.codigo ?? null,
  notas: vehicle.notas ?? null,
  estadoNota: vehicle.estadoNota ?? null,
  fechaCompra: vehicle.fechaCompra ? vehicle.fechaCompra.toISOString().slice(0, 10) : null,
  titular: vehicle.titular ?? null,
  companiaSeguro: vehicle.companiaSeguro ?? null,
  estadoCobertura: vehicle.estadoCobertura ?? null,
  area: vehicle.area,
  grupo: vehicle.grupo,
  estado: vehicle.estado,
  categoria: vehicle.categoria,
  combustible: vehicle.combustible,
  poliza: vehicle.poliza,
  rTecnica: vehicle.rTecnica,
  kmUltimoMantenimiento: vehicle.kmUltimoMantenimiento,
  kmActual: vehicle.kmActual,
  // KM por GPS: dia del ultimo tagliando, lectura desde la que cuenta el GPS (el tagliando o un odometro corregido) y como va el conteo.
  fechaUltimoMantenimiento: vehicle.fechaUltimoMantenimiento ? vehicle.fechaUltimoMantenimiento.toISOString().slice(0, 10) : null,
  kmLecturaBase: vehicle.kmLecturaBase,
  fechaLecturaBase: vehicle.fechaLecturaBase ? vehicle.fechaLecturaBase.toISOString().slice(0, 10) : null,
  kmGpsEstado: vehicle.kmGpsEstado,
  kmGpsActualizadoAt: vehicle.kmGpsActualizadoAt,
  autorizadoAreaC: vehicle.autorizadoAreaC,
  mostrarEnMapa: vehicle.mostrarEnMapa,
  visibleCliente: vehicle.visibleCliente,
  empresa: vehicle.empresa,
  // Enlazado con GMNL Logistic: con la sincronizacion encendida, matricula, modelo, estado, empresa y vencimientos se editan alli.
  hubId: vehicle.hubId ?? null,
  gestionadoEnGmnl: vehicle.hubId != null && flotaEnGmnl(),
  kmEnGmnl: kmEnGmnl(vehicle),
  createdAt: vehicle.createdAt,
  updatedAt: vehicle.updatedAt,
  // Solo viene cuando la consulta incluyo los choferes (lista de vehiculos).
  ...(vehicle.choferesAsignados && {
    conductores: vehicle.choferesAsignados.map((c) => ({
      id: c.id,
      nombre: `${c.nombre} ${c.apellido}`.trim(),
    })),
  }),
});

export const createVehicleRecordForActor = async (data, files) => {
  // Se puede crear aqui aunque la flota venga de GMNL: queda sin enlazar y se enlaza sola si alli aparece la misma matricula.
  const id = randomUUID();

  const [imagenKey, libretoKey, assicurazioneKey] = await Promise.all(
    FILE_FIELDS.map((field) => uploadVehicleFile(files?.[field]?.[0], field, id))
  );

  const vehicle = await createVehicleRecord({
    id,
    targa: data.targa,
    modelo: data.modelo,
    area: data.area,
    grupo: data.grupo,
    estado: data.estado ?? "DISPONIBLE",
    categoria: data.categoria ?? null,
    combustible: data.combustible,
    poliza: data.poliza,
    rTecnica: data.rTecnica,
    kmUltimoMantenimiento: data.kmUltimoMantenimiento,
    kmActual: data.kmActual,
    autorizadoAreaC: data.autorizadoAreaC ?? false,
    mostrarEnMapa: data.mostrarEnMapa ?? true,
    empresa: data.empresa ?? "GAMONAL",
    imagenKey,
    libretoKey,
    assicurazioneKey,
  });

  invalidateVehiclesCache();
  return toResponse(vehicle);
};

// El chofer solo necesita elegir la targa en los formularios: no recibe estado, kilometraje,
// documentos ni choferes asignados de toda la flota.
export const listVehiclesForActor = async (actor) => {
  const vehicles = await findVehiclesWithDrivers();
  if (actor?.cargo === "CHOFER") {
    return vehicles.map((v) => ({ id: v.id, targa: v.targa, modelo: v.modelo }));
  }
  return Promise.all(vehicles.map(toResponse));
};

export const getVehicleByIdForActor = async (id, actor) => {
  const vehicle = await findVehicleById(id);
  if (!vehicle) {
    throw new AppError("Vehiculo no encontrado", 404);
  }
  if (actor?.cargo === "CHOFER" && !(await driverCanSeeVehicle(actor.id, id))) {
    throw new AppError("No tienes permisos para ver este vehiculo", 403);
  }
  const respuesta = await toResponse(vehicle);
  // Solo en la ficha (no en la lista): quien mas lo uso en los ultimos 90 dias segun la cronologia. Si falla, la ficha sale igual.
  if (actor?.cargo !== "CHOFER") respuesta.choferHabitual = await choferHabitualDeVehiculo(vehicle).catch(() => null);
  return respuesta;
};

// Mostrar u ocultar en el Mapa varios vehiculos a la vez. Ocultar un vehiculo solo lo saca del Mapa: los avisos de Area C y de velocidad siguen.
export const setMapaVisibilityForActor = async ({ ids, mostrarEnMapa }) => {
  const { count } = await setVehiclesMostrarEnMapa(ids, mostrarEnMapa);
  invalidateVehiclesCache();
  return { actualizados: count };
};

// Marcar que vehiculos ven los clientes. A las apps conectadas se les vuelve a avisar de los servicios abiertos, por si ahora ya se puede dar la targa.
export const setClienteVisibilityForActor = async ({ ids, visibleCliente }) => {
  const { count } = await setVehiclesVisibleCliente(ids, visibleCliente);
  invalidateVehiclesCache();
  if (visibleCliente) void sincronizzaAperti();
  return { actualizados: count };
};

export const updateVehicleForActor = async (id, data, files) => {
  const vehicle = await findVehicleById(id);
  if (!vehicle) {
    throw new AppError("Vehiculo no encontrado", 404);
  }
  if (flotaEnGmnl() && vehicle.hubId != null) {
    const bloqueados = camposDelHubCambiados(vehicle, data);
    if (bloqueados.length) throw new AppError(`${EN_GMNL}: ${bloqueados.join(", ")} se cambian alli.`, 409, Object.fromEntries(bloqueados.map((c) => [c, ["Se edita en GMNL Logistic"]])));
  }

  // Libreto y Assicurazione llegan de GMNL (Libretto y Seguro): en un vehiculo enlazado se suben alli.
  if (flotaEnGmnl() && vehicle.hubId != null && (files?.libreto?.[0] || files?.assicurazione?.[0] || files?.imagen?.[0])) {
    throw new AppError(`${EN_GMNL}: la foto, el Libreto y la Assicurazione se suben alli (Documentos > Libretto / Seguro) y llegan aqui solos.`, 409);
  }

  const payload = { ...data };

  for (const field of FILE_FIELDS) {
    const file = files?.[field]?.[0];
    if (!file) continue;

    const keyField = `${field}Key`;
    const newKey = await uploadVehicleFile(file, field, id);

    if (vehicle[keyField]) {
      await deleteObject(vehicle[keyField]);
    }

    payload[keyField] = newKey;
  }

  const updated = await updateVehicleById(id, payload);
  invalidateVehiclesCache();
  return toResponse(updated);
};

// El chequeo de Mecanica es un endpoint aparte del PATCH generico: cada guardado deja constancia en el historial ademas de actualizar los valores
// "actuales" del vehiculo, para no perder el rastro de lecturas anteriores.
// Con GPS (el vehiculo esta en OneSystec) lo unico que se carga es el odometro del ultimo tagliando y su fecha: desde el dia siguiente los km se suman
// solos (ver vehicleKm.service.js). Tambien se puede corregir el odometro actual (kmActual solo): el GPS cuenta desde esa lectura y ese dia.
// Sin GPS, o sin fecha, sigue como antes: los dos km a mano.
const todayDate = () => new Date(`${romeDay()}T00:00:00.000Z`);

export const registerKmForActor = async (id, data, actorId) => {
  const vehicle = await findVehicleById(id);
  if (!vehicle) {
    throw new AppError("Vehiculo no encontrado", 404);
  }
  if (kmEnGmnl(vehicle)) throw new AppError(`${EN_GMNL}: los km y el proximo service se cargan alli y llegan aqui solos.`, 409);

  const fecha = data.fechaUltimoMantenimiento;
  if (fecha && fecha > romeDay()) throw new AppError("La fecha del tagliando no puede ser futura", 400, { fechaUltimoMantenimiento: ["No puede ser futura"] });
  const nuevoTagliando = data.kmUltimoMantenimiento !== undefined || fecha !== undefined;

  const kmUltimoMantenimiento = data.kmUltimoMantenimiento ?? vehicle.kmUltimoMantenimiento;
  if (nuevoTagliando && kmUltimoMantenimiento == null) throw new AppError("Cargar los KM del ultimo tagliando", 400, { kmUltimoMantenimiento: ["Pon los KM del ultimo tagliando"] });

  const patch = {};
  if (nuevoTagliando) {
    patch.kmUltimoMantenimiento = kmUltimoMantenimiento;
    if (fecha) {
      // El GPS cuenta desde el dia siguiente al tagliando: hasta que lo sume, los km actuales son los del tagliando.
      Object.assign(patch, {
        fechaUltimoMantenimiento: new Date(`${fecha}T00:00:00.000Z`),
        kmLecturaBase: kmUltimoMantenimiento,
        fechaLecturaBase: new Date(`${fecha}T00:00:00.000Z`),
        kmActual: data.kmActual ?? kmUltimoMantenimiento,
        kmGpsEstado: null,
        kmGpsActualizadoAt: null,
      });
    } else {
      const conGps = isOnesystecConfigured() && Boolean(await findOnesystecVehicleIdByPlate(vehicle.targa).catch(() => null));
      if (conGps) throw new AppError("Indica la fecha del ultimo tagliando: desde ese dia el GPS cuenta los km", 400, { fechaUltimoMantenimiento: ["Pon la fecha del tagliando"] });
      patch.kmActual = data.kmActual ?? vehicle.kmActual;
    }
  } else if (data.kmActual !== undefined) {
    patch.kmActual = data.kmActual;
    // Odometro corregido a mano: el GPS cuenta desde esta lectura y desde hoy (si ya llevaba la cuenta).
    if (vehicle.fechaLecturaBase) Object.assign(patch, { kmLecturaBase: data.kmActual, fechaLecturaBase: todayDate(), kmGpsEstado: null, kmGpsActualizadoAt: null });
  }

  const kmActual = patch.kmActual ?? vehicle.kmActual;
  if ((patch.kmUltimoMantenimiento ?? vehicle.kmUltimoMantenimiento) == null || kmActual == null) {
    throw new AppError("Cargar KM Ultimo Mantenimiento y KM Actual", 400);
  }

  const [updated] = await Promise.all([
    updateVehicleById(id, patch),
    createMantenimiento({
      vehiculoId: id,
      kmUltimoMantenimiento: patch.kmUltimoMantenimiento ?? vehicle.kmUltimoMantenimiento,
      kmActual,
      fechaMantenimiento: fecha ? new Date(`${fecha}T00:00:00.000Z`) : null,
      usuarioId: actorId,
    }),
  ]);
  invalidateVehiclesCache();
  // Los km del GPS desde el tagliando se piden aparte, sin hacer esperar al guardado (la pantalla pide el avance enseguida).
  if (patch.fechaLecturaBase) void syncVehicleKm(id).catch((err) => console.error("[km-gps] no se pudo contar:", err.message));
  return toResponse(updated);
};

// Cuenta ahora los km del GPS de un vehiculo (la pantalla de Mecanica lo pide al abrirlo y cada pocos segundos mientras falten dias): los que ya
// estaban se reutilizan y solo se piden los dias que faltan, hasta un limite por vez.
export const refreshVehicleKmForActor = async (id) => {
  const vehicle = await findVehicleById(id);
  if (!vehicle) throw new AppError("Vehiculo no encontrado", 404);
  // Con GMNL los km llegan del hub: no se cuenta el GPS aqui.
  if (kmEnGmnl(vehicle)) return { vehicle: await toResponse(vehicle), gps: { estado: "GMNL", pendientes: 0, kmGps: 0 } };
  const gps = await syncVehicleKm(id, { maxCalls: 25, forceToday: true });
  const updated = await findVehicleById(id);
  return { vehicle: await toResponse(updated), gps: { estado: gps.estado, pendientes: gps.pendientes, kmGps: gps.kmGps } };
};

const toMantenimientoResponse = (registro) => ({
  id: registro.id,
  kmUltimoMantenimiento: registro.kmUltimoMantenimiento,
  kmActual: registro.kmActual,
  fechaMantenimiento: registro.fechaMantenimiento ? registro.fechaMantenimiento.toISOString().slice(0, 10) : null,
  usuario: registro.usuario ? `${registro.usuario.nombre} ${registro.usuario.apellido}` : null,
  createdAt: registro.createdAt,
});

export const listMantenimientosForActor = async (id) => {
  const registros = await findMantenimientosByVehicleId(id);
  return registros.map(toMantenimientoResponse);
};

export const deleteMantenimientoForActor = async (vehiculoId, mantenimientoId) => {
  const registro = await findMantenimientoById(mantenimientoId);
  if (!registro || registro.vehiculoId !== vehiculoId) {
    throw new AppError("Registro de mantenimiento no encontrado", 404);
  }

  await deleteMantenimientoById(mantenimientoId);
};

const normalizeTarga = (targa) => targa?.replace(/\s+/g, "").toUpperCase() ?? "";

// Cache en memoria del mapeo targa -> vehiculo (id/targa nomas, ver
// findVehicleIdsAndTargas): la flota casi no cambia en el dia a dia (dar de alta/baja
// un vehiculo es una accion manual, rara), asi que no hace falta pedirle esto a Neon en
// cada poll del Mapa (cada 30s, ver REFRESH_INTERVAL_MS en el front) - alcanza con
// refrescarlo cada 5 min. Medida de optimizacion de costos: sin esto, apenas Velocity
// Fleet tenga datos, cada pestania del Mapa abierta le pega una consulta completa a la
// tabla de vehiculos a Neon cada 30s, para siempre.
const VEHICLES_CACHE_MS = 5 * 60 * 1000;
let cachedVehicles = null;
let cachedVehiclesAt = 0;

const getVehiclesForPositionLookup = async () => {
  if (cachedVehicles && Date.now() - cachedVehiclesAt < VEHICLES_CACHE_MS) return cachedVehicles;
  cachedVehicles = await findVehicleIdsAndTargas();
  cachedVehiclesAt = Date.now();
  return cachedVehicles;
};

// Se llama al crear/editar/borrar un vehiculo (targa incluida) para que ese cambio se
// vea de inmediato en el cruce con Velocity Fleet, en vez de esperar hasta 5 min a que
// venza el cache solo.
export const invalidateVehiclesCache = () => {
  cachedVehicles = null;
};

// El Area C de Milano solo cobra Lunes a Viernes de 7:30 a 19:30 (hora local
// Europe/Rome) - fuera de esa ventana (noche, fin de semana) circular ahi adentro no
// cuesta nada, asi que no tiene sentido generar una alerta de "hay que pagar".
// Limitacion conocida: no contempla feriados ni las suspensiones puntuales que
// publica el Comune di Milano (ej. agosto algunos anios) - esos casos raros los tiene
// que descartar a mano quien revise la seccion Area C del Mapa.
const AREA_C_START_MINUTES = 7 * 60 + 30; // 07:30
const AREA_C_END_MINUTES = 19 * 60 + 30; // 19:30

const AREA_C_NOW_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Rome",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export const isAreaCActiveNow = () => {
  const parts = AREA_C_NOW_FORMAT
    .formatToParts(new Date())
    .reduce((acc, p) => ({ ...acc, [p.type]: p.value }), {});

  if (parts.weekday === "Sat" || parts.weekday === "Sun") return false;

  const minutesSinceMidnight = Number(parts.hour) * 60 + Number(parts.minute);
  return minutesSinceMidnight >= AREA_C_START_MINUTES && minutesSinceMidnight < AREA_C_END_MINUTES;
};

// Registra una entrada al Area C (ver AreaCEntry en el schema) para cada vehiculo SIN
// autorizadoAreaC cuya posicion actual cae dentro del poligono, solo mientras el Area C
// esta activa (ver isAreaCActiveNow) - nunca un punto GPS suelto, solo el evento de
// entrada, y como mucho uno por vehiculo por dia (el Area C de Milano se paga por dia
// completo, ver findTodayEntryForVehicle). Best-effort y no bloqueante: un error aca (o
// que Neon este momentaneamente lento) nunca debe romper la respuesta de posiciones en
// vivo del Mapa.
const areaCInProgress = new Set();

// Una posicion de OneSystec puede ser de hace una hora (vehiculo quieto): sirve para ubicarlo en el Mapa, pero no para avisar de Area C ni de velocidad.
// Las de Velocity Fleet no se tocan (se evaluan como siempre).
const DETECCION_MAX_EDAD_MS = 10 * 60 * 1000;
const esPosicionFresca = (m) => m.fuente !== "ONESYSTEC" || (m.updatedAt != null && Date.now() - new Date(m.updatedAt).getTime() <= DETECCION_MAX_EDAD_MS);

const checkAreaCEntries = async (matched) => {
  if (!isAreaCActiveNow()) return;

  const insideUnauthorized = matched.filter(
    (m) => !m.autorizadoAreaC && esPosicionFresca(m) && pointInPolygon({ lat: m.lat, lng: m.lng }, AREA_C_PATH)
  );
  if (insideUnauthorized.length === 0) return;

  for (const vehicle of insideUnauthorized) {
    // Dos consultas a la vez (monitor de fondo y alguien con el mapa abierto) no deben crear la misma entrada dos veces.
    if (areaCInProgress.has(vehicle.vehicleId)) continue;
    areaCInProgress.add(vehicle.vehicleId);
    try {
      const today = await findTodayEntryForVehicle(vehicle.vehicleId);
      if (today) continue;
      const entry = await createAreaCEntry(vehicle.vehicleId, vehicle.targa);

      // Aviso (push + correo) solo al Admin y a los Responsables a los que pertenece ese vehiculo (su area de servicio o su centro),
      // y recordatorios por push hasta que se pague (ver areaCAvisos.service.js).
      trackAreaCEntry(entry);
      await avisarEntradaAreaC(entry).catch((err) => console.error("No se pudo avisar de la entrada al Area C:", err.message));
    } catch (err) {
      console.error(`No se pudo registrar la entrada al Area C de ${vehicle.targa}:`, err.message);
    } finally {
      areaCInProgress.delete(vehicle.vehicleId);
    }
  }
};

// Velocity Fleet no siempre reporta en km/h (ver speed_measure_text en la doc) - se
// convierte antes de comparar contra el umbral. Unidad desconocida => null (no se
// evalua ese vehiculo, mejor no arriesgar un falso positivo/negativo por asumir mal).
const MPH_TO_KMH = 1.60934;
const toKmh = (speed, speedUnit) => {
  if (speed == null || !speedUnit) return null;
  const unit = speedUnit.trim().toUpperCase();
  if (unit === "KM/H" || unit === "KMH") return speed;
  if (unit === "MPH") return speed * MPH_TO_KMH;
  return null;
};

// Quien manejaba el vehiculo ahora mismo: el chofer del servicio que tenia a esta hora (misma regla que usa el cruce de peajes y combustible).
// Si el vehiculo no tenia ningun servicio, null: se registra el exceso pero no se avisa a nadie.
const driverNow = async (vehicleId) => {
  const at = new Date();
  const candidates = await loadCandidates(vehicleId, at);
  if (candidates.length === 0) return null;
  const match = evaluateMatch({ transitAt: at, driverId: null, candidates, opts: { viajes: true, directo: true } });
  const record = match.recordId ? candidates.find((c) => c.id === match.recordId) : null;
  return record ? { recordId: record.id, driverId: record.driverId } : null;
};

// Registra un exceso de velocidad (ver SpeedingEvent en el schema) para cada vehiculo
// que supere SPEEDING_THRESHOLD_KMH - nunca un punto GPS suelto, y como mucho uno cada
// SPEEDING_DEDUP_MINUTES por vehiculo (un exceso sostenido de varios minutos se agrupa
// como el mismo episodio, no una fila nueva en cada poll). Best-effort y no
// bloqueante, mismo criterio que checkAreaCEntries.
// El aviso le llega SOLO al chofer que manejaba (si dos choferes usan el mismo vehiculo el mismo dia, al que iba al volante en ese momento);
// la oficina no recibe notificacion: lo ve en Vehiculos > Avisos de velocidad, cuando lo abre.
const checkSpeedingEvents = async (matched) => {
  const speeding = matched
    .map((m) => ({ ...m, speedKmh: toKmh(m.speed, m.speedUnit) }))
    .filter((m) => m.speedKmh != null && m.speedKmh > env.SPEEDING_THRESHOLD_KMH && esPosicionFresca(m));
  if (speeding.length === 0) return;

  for (const vehicle of speeding) {
    try {
      const recent = await findRecentEventForVehicle(vehicle.vehicleId, env.SPEEDING_DEDUP_MINUTES);
      if (recent) continue;
      const driving = await driverNow(vehicle.vehicleId).catch(() => null);
      await createSpeedingEvent(vehicle.vehicleId, vehicle.targa, vehicle.speedKmh, driving ?? {});

      if (driving?.driverId) {
        sendPushToUserIds([driving.driverId], {
          title: "Superaste el limite de velocidad",
          body: `Ibas a ${Math.round(vehicle.speedKmh)} km/h con ${vehicle.targa} (limite ${env.SPEEDING_THRESHOLD_KMH} km/h). Maneja con cuidado.`,
          data: { type: "speeding", targa: vehicle.targa },
        }).catch((err) => console.error("No se pudo enviar push de exceso de velocidad:", err.message));
      }
    } catch (err) {
      console.error(`No se pudo registrar el exceso de velocidad de ${vehicle.targa}:`, err.message);
    }
  }
};

// Cruza la posicion en vivo de Velocity Fleet (GPS del vehiculo, ver
// velocityFleet.service.js) con nuestros vehiculos por targa. Best-effort: si
// Velocity Fleet no responde, o esa unidad puntual no tiene el GPS instalado (no
// aparece en la respuesta), simplemente no se le devuelve posicion - el Mapa (front)
// sigue mostrando la ubicacion del celular del chofer para ese vehiculo en ese caso,
// nunca lo deja sin pin.
const matchLivePositions = async () => {
  let positions = [];
  try {
    positions = await getVehicleLivePositions();
  } catch (err) {
    console.error("No se pudo consultar Velocity Fleet:", err.message);
  }

  const byTarga = new Map(positions.map((p) => [p.targa, p]));
  const vehicles = await getVehiclesForPositionLookup();

  // Los vehiculos que Velocity Fleet no tiene pero si OneSystec (dispositivos Teltonika, los instalados mas nuevos) se ubican con la ultima
  // posicion de OneSystec. Solo los visibles en el Mapa y que Velocity no reporta.
  if (isOnesystecConfigured()) {
    const faltantes = vehicles.filter((v) => v.mostrarEnMapa && !byTarga.has(normalizeTarga(v.targa)));
    try {
      for (const p of await getOnesystecLivePositions(faltantes.map((v) => v.targa))) byTarga.set(p.targa, p);
    } catch (err) {
      console.error("No se pudo consultar OneSystec:", err.message);
    }
  }
  if (byTarga.size === 0) return [];

  const matched = vehicles
    .map((v) => {
      const position = byTarga.get(normalizeTarga(v.targa));
      if (!position) return null;
      return {
        vehicleId: v.id,
        targa: v.targa,
        autorizadoAreaC: v.autorizadoAreaC,
        mostrarEnMapa: v.mostrarEnMapa,
        lat: position.lat,
        lng: position.lng,
        speed: position.speed,
        speedUnit: position.speedUnit,
        ignition: position.ignition,
        direction: position.direction,
        updatedAt: position.updatedAt,
        fuente: position.fuente ?? "VELOCITY",
      };
    })
    .filter(Boolean);

  return matched;
};

export const listVehicleLivePositionsForActor = async () => {
  const matched = await matchLivePositions();
  if (matched.length === 0) return [];

  // A demanda de esta misma request - ver el comentario de checkAreaCEntries. Se dispara siempre que se pidan posiciones, sea desde
  // el Mapa o desde la campanita de notificaciones (y ademas la deteccion de Area C corre sola, ver runAreaCMonitor).
  await checkAreaCEntries(matched);
  await checkSpeedingEvents(matched);

  // El Mapa solo recibe los vehiculos que el Admin dejo visibles (los avisos de arriba se evaluaron con todos).
  return matched.filter((m) => m.mostrarEnMapa).map(({ autorizadoAreaC, mostrarEnMapa, fuente, ...position }) => position);
};

// Servicio actual de cada vehiculo visible en el Mapa (y con el, su chofer): ver currentServicesByVehicle. Un cache corto evita repetir la consulta
// por cada pestana del Mapa abierta.
const SERVICIOS_ACTUALES_TTL_MS = 20 * 1000;
let serviciosActualesCache = null;

export const listCurrentServicesForActor = async () => {
  if (serviciosActualesCache && Date.now() - serviciosActualesCache.at < SERVICIOS_ACTUALES_TTL_MS) return serviciosActualesCache.value;
  const vehicles = (await getVehiclesForPositionLookup()).filter((v) => v.mostrarEnMapa);
  const byVehicle = await currentServicesByVehicle(vehicles.map((v) => v.id));
  const value = vehicles.map((v) => {
    const current = byVehicle.get(v.id);
    return { vehicleId: v.id, targa: v.targa, ...(current ?? { servicio: null, driver: null, tramo: null, varios: false }) };
  });
  serviciosActualesCache = { at: Date.now(), value };
  return value;
};

// Monitor de fondo (ver startAreaCMonitor): solo la deteccion de Area C, para que los avisos salgan aunque nadie tenga el mapa abierto.
export const runAreaCMonitor = async () => {
  if (!isAreaCActiveNow()) return;
  await checkAreaCEntries(await matchLivePositions());
};

// Crea una ficha de Vehiculo (area SIN_ASIGNAR, modelo "Por completar" - para que se
// note de un vistazo que falta revisarla a mano) para cada targa que el GPS de
// Velocity Fleet reporte y que todavia no tenga ficha en la app. Pedido explicito del
// OWNER para tener un registro completo de cada targa "por si acaso". A demanda (boton
// en Vehiculos), nunca automatico en cada poll - a diferencia de Area C/exceso de
// velocidad, esto crea datos de negocio reales (una fila de Vehiculo), no una alerta
// descartable.
//
// Fuente de targas: las posiciones en vivo (unico endpoint de Velocity Fleet
// integrado hoy) - solo capta vehiculos transmitiendo EN ESE MOMENTO. Si alguno esta
// apagado justo ahora, no aparece esta vez, pero se importa solo la proxima vez que
// este encendido y se vuelva a correr esto.
export const syncVehiclesFromVelocityFleetForActor = async () => {
  if (flotaEnGmnl()) throw new AppError(`${EN_GMNL}: los vehiculos nuevos se crean alli.`, 409);
  let positions = [];
  let velocityError = null;
  try {
    positions = await getVehicleLivePositions();
  } catch (err) {
    velocityError = err;
  }

  // Dispositivos de OneSystec (los Teltonika): se vuelve a pedir la lista para encontrar los recien instalados.
  let onesystec = [];
  let onesystecError = null;
  if (isOnesystecConfigured()) {
    try {
      onesystec = await listOnesystecVehicles();
    } catch (err) {
      onesystecError = err;
    }
  }
  if (velocityError && (!isOnesystecConfigured() || onesystecError)) {
    throw new AppError(`No se pudo consultar Velocity Fleet: ${velocityError.message}`, 502);
  }

  const existingTargas = new Set(
    (await getVehiclesForPositionLookup()).map((v) => normalizeTarga(v.targa))
  );

  const seen = new Set();
  const created = [];
  // Velocity Fleet: la cuenta trae tambien vehiculos de otras empresas (UNIVEX...), asi que nacen ocultos hasta que el Admin los active.
  // OneSystec: son los dispositivos instalados en la flota, y nacen visibles en el Mapa.
  const candidates = [
    ...positions.map((p) => ({ targa: p.targa, fuente: "VELOCITY", mostrarEnMapa: false })),
    ...onesystec.map((v) => ({ targa: v.plate, fuente: "ONESYSTEC", mostrarEnMapa: true })),
  ];
  for (const candidate of candidates) {
    const normTarga = normalizeTarga(candidate.targa);
    if (!normTarga || existingTargas.has(normTarga) || seen.has(normTarga)) continue;
    seen.add(normTarga);

    const vehicle = await createVehicleRecord({
      id: randomUUID(),
      targa: normTarga,
      modelo: "Por completar",
      area: "SIN_ASIGNAR",
      estado: "DISPONIBLE",
      mostrarEnMapa: candidate.mostrarEnMapa,
    });
    created.push({ id: vehicle.id, targa: vehicle.targa, fuente: candidate.fuente });
  }

  if (created.length > 0) invalidateVehiclesCache();

  return {
    createdCount: created.length,
    created,
    velocity: created.filter((c) => c.fuente === "VELOCITY").length,
    onesystec: created.filter((c) => c.fuente === "ONESYSTEC").length,
    dispositivosOnesystec: onesystec.length,
    avisos: [velocityError && "Velocity Fleet no respondio", onesystecError && "OneSystec no respondio"].filter(Boolean),
  };
};

// El bucket es privado: la respuesta siempre lleva una URL firmada fresca del
// comprobante, nunca la key interna (mismo criterio que toResponse de vehiculos).
const toAreaCEntryResponse = async (entry) => ({
  id: entry.id,
  vehicleId: entry.vehicleId,
  targa: entry.targa,
  enteredAt: entry.enteredAt,
  pagado: entry.pagado,
  paidAt: entry.paidAt,
  comprobanteUrl: entry.comprobanteKey ? await getSignedUrlForKey(entry.comprobanteKey) : null,
});

// Seccion "Area C" del Mapa (pestanias Pagado/No pagado, ver findAllEntries).
export const listAreaCEntriesForActor = async () => {
  const entries = await findAllEntries();
  return Promise.all(entries.map(toAreaCEntryResponse));
};

// Alertas de Area C sin pagar (ver findUnpaidEntries) - para la campanita de
// notificaciones del front. Una vez marcada pagada, deja de aparecer aca (y por lo
// tanto en la campanita) - no hace falta que el usuario la descarte a mano.
export const listUnpaidAreaCEntriesForActor = async (actor) => {
  const scope = await getOfficeScope(actor);
  return findUnpaidEntries(scope ? scope.vehicleIds : null);
};

// Marca (o desmarca) una entrada de Area C como pagada, con opcionalmente una foto del
// comprobante - ver la seccion "Area C" del Mapa en el front. Reemplaza el comprobante
// anterior si ya habia uno (borra el viejo de R2 antes de subir el nuevo, mismo
// criterio que updateVehicleForActor).
export const updateAreaCEntryForActor = async (id, data, file) => {
  const entry = await findEntryById(id);
  if (!entry) {
    throw new AppError("Entrada de Area C no encontrada", 404);
  }

  const payload = { pagado: data.pagado, paidAt: data.pagado ? new Date() : null };

  if (file) {
    const buffer = await compressImage(file.buffer);
    const key = `area-c/${entry.vehicleId}/${Date.now()}-${randomUUID()}.webp`;
    await uploadObject(key, buffer, "image/webp");
    if (entry.comprobanteKey) await deleteObject(entry.comprobanteKey);
    payload.comprobanteKey = key;
  }

  const updated = await updateEntryById(id, payload);
  // Pagada: se dejan de enviar recordatorios. Si se desmarca, vuelven.
  if (updated.pagado) forgetAreaCEntry(id);
  else if (!updated.descartada) trackAreaCEntry(updated);
  return toAreaCEntryResponse(updated);
};


// Vuelve a mandar el aviso completo (push + correo) de una entrada sin pagar a los Responsables y al Admin del vehiculo: sirve para
// probar como llega o para insistir a mano. Solo el Admin (OWNER), ver la ruta.
export const resendAreaCEntryNoticeForActor = async (id) => {
  const entry = await findEntryById(id);
  if (!entry || entry.descartada) throw new AppError("Entrada de Area C no encontrada", 404);
  if (entry.pagado) throw new AppError("Esta entrada ya esta pagada: no hay nada que avisar", 400);
  return avisarEntradaAreaC(entry);
};

// Elimina una entrada de Area C que no queremos guardar (boton "Eliminar" de Mapa >
// Area C, tras confirmar en el front). Siempre borra el comprobante de R2. Si la entrada
// es de HOY (hora de Roma) no se borra la fila sino que se oculta (descartada): el Area C
// se cobra por dia y checkAreaCEntries crea una entrada nueva si no encuentra ninguna de
// hoy - sin esa marca, el registro reaparecia al siguiente chequeo (y con un push
// nuevo) mientras el vehiculo siguiera dentro. Las de dias anteriores se borran de verdad.
export const deleteAreaCEntryForActor = async (id) => {
  const entry = await findEntryById(id);
  if (!entry || entry.descartada) {
    throw new AppError("Entrada de Area C no encontrada", 404);
  }

  if (entry.comprobanteKey) await deleteObject(entry.comprobanteKey);
  forgetAreaCEntry(id);

  if (romeDay(entry.enteredAt) === romeDay(new Date())) {
    await updateEntryById(id, { descartada: true, comprobanteKey: null, pagado: false, paidAt: null });
  } else {
    await deleteAreaCEntryById(id);
  }

  return { id };
};

// Medida de optimizacion de costos (storage de Neon): sin esto, AreaCEntry crece para
// siempre. Solo poda lo que sigue SIN pagar (ver findUnpaidEntriesOlderThan) - una
// pagada queda de por vida, igual que cualquier otro documento de la app. Si alguna
// (sin pagar) tenia una foto de comprobante subida igual, se borra tambien de R2 antes
// de borrar la fila, para no dejar archivos huerfanos.
export const cleanupOldAreaCEntries = async () => {
  const cutoffDate = new Date(Date.now() - env.AREA_C_ENTRY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  // Ademas de lo sin pagar vencido, se limpian las "eliminadas" de hace mas de 1 dia (ya
  // pasaron a otro dia de Roma, la marca no hace falta - ver deleteAreaCEntryForActor).
  const discardedCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const toDelete = [
    ...(await findUnpaidEntriesOlderThan(cutoffDate)),
    ...(await findDiscardedEntriesOlderThan(discardedCutoff)),
  ].filter((entry, index, all) => all.findIndex((other) => other.id === entry.id) === index);
  if (toDelete.length === 0) {
    return { deletedCount: 0, retentionDays: env.AREA_C_ENTRY_RETENTION_DAYS, cutoffDate };
  }

  const keysToDelete = toDelete.map((e) => e.comprobanteKey).filter(Boolean);
  await Promise.all(keysToDelete.map(deleteObject));
  await deleteAreaCEntriesByIds(toDelete.map((e) => e.id));

  return { deletedCount: toDelete.length, retentionDays: env.AREA_C_ENTRY_RETENTION_DAYS, cutoffDate };
};

// Excesos de velocidad (ver checkSpeedingEvents). Ya no hay aviso en la campanita de la oficina: se ven en Vehiculos > Avisos de velocidad, y solo
// cuando se abre esa parte. Un Responsable ve unicamente los de los vehiculos de su asignacion. Cada evento trae el chofer que manejaba.
// "day" (YYYY-MM-DD, hora de Roma) o "vehicleId": el detalle que se abrio. Sin filtros no devuelve nada (no hay lista "de todos").
const withDrivers = async (events) => {
  const ids = [...new Set(events.map((e) => e.driverId).filter(Boolean))];
  const names = ids.length ? await findUserNamesByIds(ids) : new Map();
  return events.map((e) => ({ ...e, driver: e.driverId ? (names.get(e.driverId) ?? null) : null }));
};

export const listSpeedingEventsForActor = async (actor, { day, vehicleId } = {}) => {
  const scope = await getOfficeScope(actor);
  const ids = scope ? scope.vehicleIds : null;
  if (day) {
    const [year, month, date] = day.split("-").map(Number);
    return withDrivers(await findEventsInRange(buildLocalDateRange(year, month, date, "Europe/Rome"), ids));
  }
  if (vehicleId) return withDrivers(await findEventsForVehicle(vehicleId, ids));
  return [];
};

// Los excesos del propio usuario en los ultimos 7 dias (lo que ve el chofer en sus avisos).
export const listMySpeedingEventsForActor = async (actor) => {
  const events = await findEventsForDriver(actor.id, new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
  return events.map((e) => ({ id: e.id, targa: e.targa, speedKmh: e.speedKmh, occurredAt: e.occurredAt, thresholdKmh: env.SPEEDING_THRESHOLD_KMH }));
};

// Control de Flota: un resumen chico (por dia y por vehiculo) para armar los acordeones
// sin traer ningun evento; el detalle se pide despues, a demanda.
export const getSpeedingSummaryForActor = async (actor) => {
  const scope = await getOfficeScope(actor);
  const ids = scope ? scope.vehicleIds : null;
  const [days, vehicles] = await Promise.all([summarizeEventsByDay(ids), summarizeEventsByVehicle(ids)]);
  return {
    thresholdKmh: env.SPEEDING_THRESHOLD_KMH,
    retentionDays: env.SPEEDING_EVENT_RETENTION_DAYS,
    total: days.reduce((sum, d) => sum + d.count, 0),
    days,
    vehicles,
  };
};

// Medida de optimizacion de costos (storage de Neon): sin excepciones (a diferencia de
// AreaCEntry, aca no hay "pagado" que conservar de por vida) - se poda todo lo que
// supere SPEEDING_EVENT_RETENTION_DAYS.
export const cleanupOldSpeedingEvents = async () => {
  const cutoffDate = new Date(Date.now() - env.SPEEDING_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const { count } = await deleteSpeedingEventsOlderThan(cutoffDate);
  return { deletedCount: count, retentionDays: env.SPEEDING_EVENT_RETENTION_DAYS, cutoffDate };
};

export const deleteVehicleForActor = async (id) => {
  const vehicle = await findVehicleById(id);
  if (!vehicle) {
    throw new AppError("Vehiculo no encontrado", 404);
  }
  if (flotaEnGmnl() && vehicle.hubId != null) throw new AppError(`${EN_GMNL}: dalo de baja alli (aqui queda archivado, sin perder sus servicios).`, 409);

  const keysToDelete = [vehicle.imagenKey, vehicle.libretoKey, vehicle.assicurazioneKey].filter(Boolean);
  await Promise.all(keysToDelete.map(deleteObject));

  await deleteVehicleById(id);
  invalidateVehiclesCache();
};

// "A donde llegaria y en cuanto tiempo si un vehiculo/chofer saliera ahora desde su
// posicion actual hacia una direccion o ciudad escrita a mano" (Mapa, buscador de
// targa) - reutiliza el geocoder que ya usan los registros (con cache en
// GeocodeCache, sin costo extra a Google en direcciones repetidas) y el mismo
// calculo de ruta que la ETA en vivo de un servicio. origenLat/Lng los manda el
// front (la posicion que ya esta mostrando en el marcador). Best-effort: si la
// direccion no geocodifica o no se puede calcular la ruta, se devuelve null y el
// front muestra "no disponible", no se rompe la busqueda.
export const getEtaToDestinationForActor = async ({ origenLat, origenLng, destino }) => {
  let destinoCoords;
  try {
    destinoCoords = await geocodeAddress(destino);
  } catch {
    return null;
  }

  const ruta = await calculateRoute([{ lat: origenLat, lng: origenLng }, destinoCoords]);
  if (!ruta) return null;

  return {
    distanciaKm: ruta.distanciaKm,
    duracionMin: ruta.duracionMin,
    // OSRM ya devuelve la geometria completa en la misma consulta que calcula
    // distancia/duracion (ver calculateRoute) - no es una llamada extra, es aprovechar
    // lo que ya vino, para poder dibujar la ruta en el mapa.
    geometria: ruta.geometria,
    destino: destinoCoords,
  };
};
