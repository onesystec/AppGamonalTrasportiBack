import { findEventsForDriverInRange } from "../models/speedingEvent.model.js";
import { env } from "../config/env.js";
import { findDriverServicesForEstilo } from "../models/meta.model.js";
import { findRecordById, updateRecordById } from "../models/record.model.js";
import { CATEGORIAS_ESTILO, aggregateEstilo, estiloWindow } from "../utils/drivingStyle.js";
import { AppError } from "../utils/AppError.js";
import { romeDay } from "../utils/romeTime.js";
import { findOnesystecVehicleIdByPlate, getVehicleDrivingStyle, isOnesystecConfigured } from "./onesystec.service.js";

const MIN_MS = 60000;
const DAY_MS = 24 * 60 * MIN_MS;
const DAYS = 30;
// Un servicio recien terminado todavia puede recibir reportes del GPS atrasados: se espera un rato.
const SETTLE_MS = 15 * MIN_MS;
const RETRY_AFTER_FAILURE_MS = 30 * MIN_MS;
const MAX_ENQUEUE_PER_CALL = 25;
const MAX_QUEUE = 300;

// Guarda en el servicio lo que importa de la respuesta de OneSystec (no toda).
const toStored = (body, from, to) => ({
  desde: new Date(from).toISOString(),
  hasta: new Date(to).toISOString(),
  km: typeof body?.distanceKm === "number" ? body.distanceKm : 0,
  calidad: body?.quality ?? "no_data",
  incidentes: body?.incidents ?? null,
  puntosPorIncidente: body?.rules?.pointsPerIncidentPer100Km ?? null,
  minKm: body?.rules?.minDistanceKm ?? null,
});

// Calcula (y guarda) el estilo de manejo del vehiculo SOLO durante el tramo de un servicio (su jornada declarada o, sin ella, de la salida a la llegada).
// Lanza si el GPS no responde o no conoce el vehiculo: el servicio queda pendiente y se reintenta mas tarde.
export const computeEstiloForRecord = async (recordId) => {
  if (!isOnesystecConfigured()) throw new AppError("La conexion con el GPS no esta configurada", 503);
  const record = await findRecordById(recordId);
  const window = record ? estiloWindow(record) : null;
  if (!window || !record.vehicle?.targa) return null;

  const { from, to } = window;
  // Jornada imposible (fin antes del inicio o mas de 31 dias): se marca sin datos para no insistir.
  if (to <= from || to - from > 31 * DAY_MS) {
    const stored = { desde: null, hasta: null, km: 0, calidad: "no_data", incidentes: null };
    await updateRecordById(record.id, { estiloManejo: stored, estiloCalculadoAt: new Date() });
    return stored;
  }

  const onesystecId = await findOnesystecVehicleIdByPlate(record.vehicle.targa);
  if (!onesystecId) throw new AppError(`El vehiculo ${record.vehicle.targa} no esta en el GPS`, 404);
  const stored = toStored(await getVehicleDrivingStyle(onesystecId, from, to), from, to);
  await updateRecordById(record.id, { estiloManejo: stored, estiloCalculadoAt: new Date() });
  return stored;
};

// Cola de un servicio a la vez (OneSystec limita las peticiones por minuto) y sin esperar a nadie: se llama al
// enviar o ajustar las horas, y al abrir el dashboard para los servicios que aun no tienen su puntaje.
const queue = [];
const queued = new Set();
const computing = new Set();
const lastFailureAt = new Map();
let running = false;

const pump = async () => {
  if (running) return;
  running = true;
  try {
    while (queue.length > 0) {
      const id = queue.shift();
      queued.delete(id);
      computing.add(id);
      try {
        await computeEstiloForRecord(id);
        lastFailureAt.delete(id);
      } catch (err) {
        lastFailureAt.set(id, Date.now());
        console.error(`[estilo] no se pudo calcular el del servicio ${id}:`, err.message);
      } finally {
        computing.delete(id);
      }
    }
  } finally {
    running = false;
  }
};

export const refreshEstiloInBackground = (recordId, { force = false } = {}) => {
  if (!isOnesystecConfigured() || queued.has(recordId) || computing.has(recordId) || queue.length >= MAX_QUEUE) return;
  if (!force && Date.now() - (lastFailureAt.get(recordId) ?? 0) < RETRY_AFTER_FAILURE_MS) return;
  queued.add(recordId);
  queue.push(recordId);
  void pump();
};

// Estilo de manejo de quien consulta: suma los incidentes y km de SUS servicios de los ultimos 30 dias (solo el
// tramo que manejo, aunque el vehiculo lo usen otros choferes) y aplica la formula de OneSystec. Los servicios
// que aun no tienen su dato se calculan en segundo plano; mientras tanto se usa lo que ya hay.
// Devuelve null si no hay GPS configurado ni servicios con jornada; es solo informativo.
// Con `month` (AAAA-MM) cuenta solo los servicios de ese mes (el actual, hasta hoy); sin el, los ultimos 30 dias.
export const getMyDrivingStyle = async (actor, { month } = {}) => {
  if (!isOnesystecConfigured()) return null;
  let services;
  let dias = DAYS;
  if (month) {
    const [y, m] = month.split("-").map(Number);
    // Margen de un dia a cada lado por la zona horaria; el filtro exacto es por dia de Roma.
    const from = new Date(Date.UTC(y, m - 1, 1) - DAY_MS);
    const to = new Date(Date.UTC(y, m, 1) + DAY_MS);
    services = (await findDriverServicesForEstilo({ driverId: actor.id, from, to })).filter(
      (s) => romeDay(s.fechaServicio).slice(0, 7) === month
    );
    const today = romeDay();
    dias = today.slice(0, 7) === month ? Number(today.slice(8, 10)) : new Date(Date.UTC(y, m, 0)).getUTCDate();
  } else {
    services = await findDriverServicesForEstilo({ driverId: actor.id, from: new Date(Date.now() - DAYS * DAY_MS) });
  }

  const ready = [];
  let pendientes = 0;
  for (const s of services) {
    if (s.estiloCalculadoAt && s.estiloManejo) {
      ready.push(s.estiloManejo);
    } else if ((estiloWindow(s)?.to ?? Infinity) <= Date.now() - SETTLE_MS) {
      pendientes += 1;
      if (pendientes <= MAX_ENQUEUE_PER_CALL) refreshEstiloInBackground(s.id);
    }
  }

  const result = aggregateEstilo(ready);
  if (!result) return pendientes > 0 ? { puntaje: null, calculando: true, dias, servicios: 0, pendientes } : null;
  return { puntaje: result.puntaje, categorias: result.categorias, dias, servicios: ready.length, pendientes };
};

// Detalle de "Estilo de manejo" para el chofer: los eventos del mes. Incidentes por categoria (frenadas, aceleraciones y giros
// bruscos, exceso de velocidad) sumados de sus servicios, y los excesos de velocidad uno por uno (el sistema guarda solo los
// ultimos SPEEDING_EVENT_RETENTION_DAYS dias). Cada categoria es null si el dispositivo no la pudo medir.
export const getMyDrivingDetail = async (actor, { month } = {}) => {
  const key = month ?? romeDay().slice(0, 7);
  const [y, m] = key.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1) - DAY_MS);
  const to = new Date(Date.UTC(y, m, 1) + DAY_MS);
  const services = (await findDriverServicesForEstilo({ driverId: actor.id, from, to })).filter(
    (s) => romeDay(s.fechaServicio).slice(0, 7) === key
  );
  const ready = services.filter((s) => s.estiloCalculadoAt && s.estiloManejo && s.estiloManejo.calidad !== "no_data");
  const incidentes = Object.fromEntries(
    CATEGORIAS_ESTILO.map((cat) => {
      const values = ready.map((s) => s.estiloManejo.incidentes?.[cat]).filter((n) => typeof n === "number");
      return [cat, values.length ? values.reduce((a, b) => a + b, 0) : null];
    })
  );
  const km = Math.round(ready.reduce((a, s) => a + (s.estiloManejo.km > 0 ? s.estiloManejo.km : 0), 0) * 10) / 10;
  // Excesos en el mes (hora de Roma): margen de un dia y filtro exacto por dia de Roma.
  const excesos = (await findEventsForDriverInRange(actor.id, from, to))
    .filter((e) => romeDay(e.occurredAt).slice(0, 7) === key)
    .map((e) => ({ id: e.id, targa: e.targa, speedKmh: e.speedKmh, occurredAt: e.occurredAt }));
  return {
    month: key,
    km,
    servicios: ready.length,
    serviciosSinCalcular: services.length - ready.length,
    incidentes,
    excesosVelocidad: excesos,
    umbralKmh: env.SPEEDING_THRESHOLD_KMH,
    retencionDias: env.SPEEDING_EVENT_RETENTION_DAYS,
  };
};
