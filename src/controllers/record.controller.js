import {
  ajustarKmViajeForActor,
  compactarForActor,
  descompactarForActor,
  listCompactableForActor,
  reordenarForActor,
} from "../services/compactado.service.js";
import {
  confirmarRetiroForActor,
  aceptarAsignacionChofer,
  listarVehiculosParaAsignacion,
  createRecord,
  deleteRecord,
  exportRecordsForActor,
  getLiveEtaForRecord,
  getRecordByIdForActor,
  listPendingRecordsForActor,
  listSinAsignarForActor,
  ultimosAplicativosForActor,
  listRecordsForActor,
  listRecordsResumenForActor,
  listRecordsSummaryForActor,
  searchRecordsForActor,
  setFaltantesExcepcionForActor,
  updateDeclaracionesForActor,
  updateRecordForActor,
} from "../services/record.service.js";
import { aprobarCierreForActor, rechazarCierreForActor, solicitarCierreForActor } from "../services/cierreChofer.service.js";
import { getCircuitMapData } from "../services/rutaEstimada.service.js";
import { exportFullRecordsForActor } from "../services/recordExport.service.js";
import {
  anotarKmReprogramadoForActor,
  deshacerReprogramacionForActor,
  gpsKmForRecordForActor,
  previewReprogramacionForActor,
  reprogramarRecordForActor,
} from "../services/reprogramacion.service.js";
import { anularRecordForActor } from "../services/anulacion.service.js";
import { fijarKmPagoForActor } from "../services/kmPago.service.js";
import { countUnsupportedForDriver } from "../services/faltantes.service.js";
import { buildDateRange } from "../utils/dateRange.js";
import { getRecorridoForActor } from "../services/recorridoReal.service.js";
import { linkSolicitudToRecord } from "../services/solicitud.service.js";
import { getRecordChanges } from "../utils/recordChanges.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { emitHubEvent } from "../services/hubEvents.service.js";
import { cachedResponse } from "../utils/responseCache.js";
import { romeDay } from "../utils/romeTime.js";

const RECORDS_CACHE_TTL_MS = 60 * 1000;

export const create = asyncHandler(async (req, res) => {
  const { solicitudId, ...data } = req.body;
  const record = await createRecord(data, { actor: req.user });
  emitHubEvent({ entidad: "servicio", entidadId: record?.id, accion: "crear", actor: req.user, despues: record });
  if (solicitudId) await linkSolicitudToRecord(req.user, solicitudId, record.id);
  res.status(201).json({ success: true, data: { record } });
});

// ?days=N (opcional): acota a los ultimos N dias en vez de traer todo el historico -
// usado por paginas que solo necesitan una ventana reciente (ej. Resumen general/
// semanal). Sin el query param, comportamiento identico a siempre (todo el historial).
export const list = asyncHandler(async (req, res) => {
  const days = Number(req.query.days);
  const dateRange =
    Number.isFinite(days) && days > 0
      ? { gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000), lt: new Date(Date.now() + 24 * 60 * 60 * 1000) }
      : undefined;
  // ?vista=resumen: version liviana para el dashboard del Admin (ver listRecordsResumenForActor).
  const resumen = req.query.vista === "resumen";
  const load = () => (resumen ? listRecordsResumenForActor(req.user, dateRange) : listRecordsForActor(req.user, dateRange));

  // Para Admin y Responsables el listado es pesado (miles de servicios) y lo piden varias pantallas: se
  // comparte la consulta y se reutiliza hasta 60 s, o hasta que se guarde algun servicio o combustible.
  // La clave incluye las areas de quien pregunta, porque lo que ve depende de ellas.
  const privileged = req.user.cargo === "OWNER" || req.user.cargo === "ADMIN";
  const records = privileged
    ? await cachedResponse(
        [
          "records",
          resumen ? "resumen" : "completo",
          Number.isFinite(days) ? days : "todo",
          romeDay(),
          // Lo que se devuelve depende solo del cargo y de las areas (no de quien pregunta): todos los
          // Admin comparten una consulta y los Responsables con las mismas areas, otra.
          req.user.cargo === "OWNER" ? "todo" : [...(req.user.areasPermitidas ?? [])].sort().join(","),
        ].join("|"),
        RECORDS_CACHE_TTL_MS,
        load
      )
    : await load();
  res.status(200).json({ success: true, data: { records } });
});

// Export CSV de Registros (ver ExportRecordsModal.jsx del front) - todos los filtros
// ya vienen normalizados por exportRecordsQuerySchema (validate middleware). Devuelve
// JSON (mismo shape que el resto de la app); el CSV en si se arma en el frontend.
export const exportRecords = asyncHandler(async (req, res) => {
  if (req.query.formato === "completo") {
    const csv = await exportFullRecordsForActor(req.user, req.query);
    return res.status(200).json({ success: true, data: { csv } });
  }
  const records = await exportRecordsForActor(req.user, req.query);
  res.status(200).json({ success: true, data: { records } });
});

// Panel de "Pendientes" de Registros: acotado a +/-3 dias, no el historico completo.
export const listUltimosAplicativos = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { ultimos: await ultimosAplicativosForActor() } });
});

export const listSinAsignar = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.status(200).json({ success: true, data: { records: await listSinAsignarForActor(req.user) } });
});

export const listPending = asyncHandler(async (req, res) => {
  const records = await listPendingRecordsForActor(req.user);
  res.status(200).json({ success: true, data: { records } });
});

// Buscador de Registros (codigo/cliente/chofer/destino), con limite de resultados.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ESTADOS = ["IN_SOSPESO", "IN_CONSEGNA", "RITIRATO", "CONSEGNATO", "ANNULLATO", "RISCHEDULATO"];
const SPEDIZZIONI = ["DHL", "AB_SERVICE", "EXTRA_PIAZZA", "EXTRAS_STEFANIA"];
const only = (value, ok) => (typeof value === "string" && ok(value) ? value : undefined);
// Importe en euros (acepta coma decimal); cualquier otra cosa se ignora.
const euros = (value) => {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const n = Number(value.trim().replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n < 1e9 ? n : undefined;
};

// Filtros opcionales de la busqueda (solo se aceptan valores con el formato esperado; el resto se ignora).
export const search = asyncHandler(async (req, res) => {
  const { q, driverId, vehicleId, clientId, estado, targa, spedizzione, from, to, montoMin, montoMax } = req.query;
  const estados = typeof estado === "string" ? estado.split(",").filter((e) => ESTADOS.includes(e)) : [];
  const { records, total } = await searchRecordsForActor(req.user, {
    q: typeof q === "string" ? q : "",
    driverId: only(driverId, (v) => UUID.test(v)),
    vehicleId: only(vehicleId, (v) => UUID.test(v)),
    clientId: only(clientId, (v) => UUID.test(v)),
    estados,
    targa: typeof targa === "string" && targa.trim().length >= 2 ? targa.trim().slice(0, 12) : undefined,
    spedizzione: only(spedizzione, (v) => SPEDIZZIONI.includes(v)),
    from: only(from, (v) => DAY.test(v)),
    to: only(to, (v) => DAY.test(v)),
    montoMin: euros(montoMin),
    montoMax: euros(montoMax),
  });
  res.status(200).json({ success: true, data: { records, total } });
});

// Ya no se sincroniza con AppSheet, asi que nunca hay fallos. Se deja la ruta (vacia) para que los APK instalados
// que todavia la consultan para la campanita no fallen.
export const listSyncFailures = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { records: [] } });
});

export const listByYear = asyncHandler(async (req, res) => {
  const dateRange = buildDateRange(req.params.year);
  const records = await listRecordsForActor(req.user, dateRange);
  res.status(200).json({ success: true, data: { records } });
});

export const listByMonth = asyncHandler(async (req, res) => {
  const dateRange = buildDateRange(req.params.year, req.params.month);
  const records = await listRecordsForActor(req.user, dateRange);
  res.status(200).json({ success: true, data: { records } });
});

export const listByDay = asyncHandler(async (req, res) => {
  const dateRange = buildDateRange(req.params.year, req.params.month, req.params.day);
  const records = await listRecordsForActor(req.user, dateRange);
  res.status(200).json({ success: true, data: { records } });
});

// Version liviana de listByMonth: solo id/fechaServicio/estado, para armar el
// acordeon de dias sin traer stops/ruta/economico de cada registro del mes.
// Que dias de servicios cambiaron desde la ultima consulta de la pantalla (ver utils/recordChanges.js): barato, sin base de datos.
export const recordChanges = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: getRecordChanges({ desde: req.query.desde, instancia: req.query.instancia }) });
});

export const listSummaryByMonth = asyncHandler(async (req, res) => {
  const dateRange = buildDateRange(req.params.year, req.params.month);
  const records = await listRecordsSummaryForActor(req.user, dateRange);
  res.status(200).json({ success: true, data: { records } });
});

export const getById = asyncHandler(async (req, res) => {
  const record = await getRecordByIdForActor(req.user, req.params.id);
  res.status(200).json({ success: true, data: { record } });
});

export const update = asyncHandler(async (req, res) => {
  const record = await updateRecordForActor(req.user, req.params.id, req.body);
  emitHubEvent({ entidad: "servicio", entidadId: req.params.id, accion: "editar", actor: req.user, despues: record, camposEnviados: Object.keys(req.body ?? {}) });
  res.status(200).json({ success: true, data: { record } });
});

export const updateDeclaraciones = asyncHandler(async (req, res) => {
  const record = await updateDeclaracionesForActor(req.user, req.params.id, req.body);
  res.status(200).json({ success: true, data: { record } });
});

export const setExcepcion = asyncHandler(async (req, res) => {
  const record = await setFaltantesExcepcionForActor(req.user, req.params.id, req.body);
  res.status(200).json({ success: true, data: { record } });
});

export const listCompactables = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { servicios: await listCompactableForActor(req.user) } });
});

export const compactar = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, data: { viaje: await compactarForActor(req.user, req.body.recordIds) } });
});

export const reordenarCompactado = asyncHandler(async (req, res) => {
  const viaje = await reordenarForActor(req.user, req.params.compactadoId, req.body.recordIds);
  res.status(200).json({ success: true, data: { viaje } });
});

// Registros sin sustentar del propio chofer (peajes y carburante de sus servicios hechos): para el dashboard.
export const sinSustentar = asyncHandler(async (req, res) => {
  const data = await countUnsupportedForDriver(req.user.id, { month: req.query.month });
  res.status(200).json({ success: true, data });
});

// Circuito del servicio (o del viaje) para dibujarlo en un mapa y verificarlo.
export const circuitoMapa = asyncHandler(async (req, res) => {
  const record = await getRecordByIdForActor(req.user, req.params.id);
  // "?recalcular=1": el Admin vuelve a calcular el circuito de un servicio ya guardado (por ejemplo tras mejorar el calculo de rutas).
  // Los precios de los peajes son datos economicos: el chofer no los ve.
  const data = await getCircuitMapData(record.id, { recalcular: req.query.recalcular === "1" && req.user.cargo === "OWNER", conPrecios: req.user.cargo !== "CHOFER" });
  res.status(200).json({ success: true, data: data ?? { circuito: null, puntos: [], geometria: null } });
});

// Recorrido real del servicio (GPS de OneSystec) comparado con la ruta planificada. ?recalcular=1 lo vuelve a pedir al GPS.
export const recorridoReal = asyncHandler(async (req, res) => {
  const data = await getRecorridoForActor(req.user, req.params.id, { recalcular: req.query.recalcular === "1" });
  res.status(200).json({ success: true, data });
});

export const ajustarKmViaje = asyncHandler(async (req, res) => {
  const viaje = await ajustarKmViajeForActor(req.user, req.params.compactadoId, req.body);
  res.status(200).json({ success: true, data: { viaje } });
});

export const descompactar = asyncHandler(async (req, res) => {
  await descompactarForActor(req.user, req.params.compactadoId);
  res.status(204).send();
});

export const remove = asyncHandler(async (req, res) => {
  await deleteRecord(req.user, req.params.id);
  emitHubEvent({ entidad: "servicio", entidadId: req.params.id, accion: "borrar", actor: req.user });
  res.status(204).send();
});

// A demanda desde el mapa: solo se pide para el servicio que el OWNER/ADMIN tiene
// abierto/seleccionado en ese momento, no para todos los servicios activos.
export const getLiveEta = asyncHandler(async (req, res) => {
  const eta = await getLiveEtaForRecord(req.user, req.params.id);
  res.status(200).json({ success: true, data: { eta } });
});

// Reprogramacion (Admin/Responsable): datos para el panel, km del GPS, reprogramar y deshacer.
export const reprogramacionPrevia = asyncHandler(async (req, res) => {
  const data = await previewReprogramacionForActor(req.user, req.params.id, req.query);
  res.status(200).json({ success: true, data });
});

export const reprogramacionKmGps = asyncHandler(async (req, res) => {
  const data = await gpsKmForRecordForActor(req.user, req.params.id);
  res.status(200).json({ success: true, data });
});

export const reprogramar = asyncHandler(async (req, res) => {
  const data = await reprogramarRecordForActor(req.user, req.params.id, req.body);
  res.status(201).json({ success: true, data });
});

export const fijarKmPago = asyncHandler(async (req, res) => {
  const record = await fijarKmPagoForActor(req.user, req.params.id, req.body);
  res.status(200).json({ success: true, data: { record } });
});

export const anular = asyncHandler(async (req, res) => {
  const record = await anularRecordForActor(req.user, req.params.id, req.body);
  res.status(200).json({ success: true, data: { record } });
});

export const anotarKmReprogramado = asyncHandler(async (req, res) => {
  const record = await anotarKmReprogramadoForActor(req.user, req.params.id, req.body);
  res.status(200).json({ success: true, data: { record } });
});

export const deshacerReprogramacion = asyncHandler(async (req, res) => {
  const record = await deshacerReprogramacionForActor(req.user, req.params.id);
  res.status(200).json({ success: true, data: { record } });
});


export const aceptarAsignacion = asyncHandler(async (req, res) => {
  const record = await aceptarAsignacionChofer(req.user, req.params.id);
  res.json({ success: true, data: { record } });
});

export const vehiculosAsignacion = asyncHandler(async (req, res) => {
  const vehicles = await listarVehiculosParaAsignacion(req.user, req.params.id);
  res.json({ success: true, data: { vehicles } });
});

export const confirmarVehiculoAsignacion = asyncHandler(async (req, res) => {
  const record = await updateRecordForActor(req.user, req.params.id, req.body, { confirmarVehiculo: true });
  res.json({ success: true, data: { record } });
});

// Reprogramar/anular pedido por el chofer y aprobado por el supervisor.
export const solicitarCierre = asyncHandler(async (req, res) => {
  const record = await solicitarCierreForActor(req.user, req.params.id, req.body, req.file);
  res.status(200).json({ success: true, data: { record } });
});
export const aprobarCierre = asyncHandler(async (req, res) => {
  const record = await aprobarCierreForActor(req.user, req.params.id);
  res.status(200).json({ success: true, data: { record } });
});
export const rechazarCierre = asyncHandler(async (req, res) => {
  const record = await rechazarCierreForActor(req.user, req.params.id);
  res.status(200).json({ success: true, data: { record } });
});

// Retiro del paquete con la foto de la bolla (chofer).
export const confirmarRetiro = asyncHandler(async (req, res) => {
  const record = await confirmarRetiroForActor(req.user, req.params.id, req.file, req.body);
  res.status(200).json({ success: true, data: { record } });
});
