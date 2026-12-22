import { findMeetingPointForActor, findMeetingSuggestionsForActor, getMeetingRoutesForActor } from "../services/puntoEncuentro.service.js";
import { getPushDiagnostics, sendTestPushToUser } from "../services/pushNotification.service.js";
import { getVelocityFleetUsageStats } from "../services/velocityFleet.service.js";
import {
  cleanupOldAreaCEntries,
  deleteAreaCEntryForActor,
  cleanupOldSpeedingEvents,
  createVehicleRecordForActor,
  deleteMantenimientoForActor,
  deleteVehicleForActor,
  getEtaToDestinationForActor,
  getVehicleByIdForActor,
  listAreaCEntriesForActor,
  listMantenimientosForActor,
  getSpeedingSummaryForActor,
  listMySpeedingEventsForActor,
  listSpeedingEventsForActor,
  listUnpaidAreaCEntriesForActor,
  listVehicleLivePositionsForActor,
  listVehiclesForActor,
  refreshVehicleKmForActor,
  registerKmForActor,
  listCurrentServicesForActor,
  setMapaVisibilityForActor,
  setClienteVisibilityForActor,
  syncVehiclesFromVelocityFleetForActor,
  resendAreaCEntryNoticeForActor,
  updateAreaCEntryForActor,
  updateVehicleForActor,
} from "../services/vehicle.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { emitHubEvent } from "../services/hubEvents.service.js";

export const create = asyncHandler(async (req, res) => {
  const vehicle = await createVehicleRecordForActor(req.body, req.files);
  emitHubEvent({ entidad: "vehiculo", entidadId: vehicle?.id, accion: "crear", actor: req.user, despues: vehicle });
  res.status(201).json({ success: true, data: { vehicle } });
});

export const list = asyncHandler(async (req, res) => {
  const vehicles = await listVehiclesForActor(req.user);
  res.status(200).json({ success: true, data: { vehicles } });
});

export const listLivePositions = asyncHandler(async (req, res) => {
  const positions = await listVehicleLivePositionsForActor();
  res.status(200).json({ success: true, data: { positions } });
});

// Importa a demanda las targas que reporte Velocity Fleet y que todavia no tengan
// ficha en la app (ver syncVehiclesFromVelocityFleetForActor) - boton en Vehiculos.
export const listCurrentServices = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { vehiculos: await listCurrentServicesForActor() } });
});

export const setClienteVisibility = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await setClienteVisibilityForActor(req.body) });
});

export const setMapaVisibility = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await setMapaVisibilityForActor(req.body) });
});

export const syncVehiclesFromVelocityFleet = asyncHandler(async (req, res) => {
  const result = await syncVehiclesFromVelocityFleetForActor();
  res.status(200).json({ success: true, data: result });
});

// Monitoreo de uso de Velocity Fleet (medida de optimizacion de costos): expone el
// contador en memoria de velocityFleet.service.js para poder notar un pico anormal de
// consultas antes de que impacte en la factura.
export const getVelocityFleetUsage = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: getVelocityFleetUsageStats() });
});

// Diagnostico de notificaciones push (ver pushNotification.service.js) - para
// confirmar si FIREBASE_SERVICE_ACCOUNT_JSON quedo bien configurado en Render sin
// tener que buscar en los logs.
export const getPushStatus = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: getPushDiagnostics() });
});

// Prueba de notificaciones: manda un aviso SOLO a los dispositivos de quien lo pide y
// devuelve cuantos dispositivos tiene registrados y si Apple/Firebase aceptaron el aviso.
export const sendPushTest = asyncHandler(async (req, res) => {
  const resultado = await sendTestPushToUser(req.user.id);
  res.status(200).json({ success: true, data: resultado });
});

// ETA a un destino escrito a mano desde la posicion actual de un vehiculo/chofer (ver
// buscador de targa del Mapa en el front).
export const getEtaToDestination = asyncHandler(async (req, res) => {
  const eta = await getEtaToDestinationForActor(req.body);
  res.status(200).json({ success: true, data: { eta } });
});

// Punto de encuentro entre dos vehiculos/direcciones (Mapa, pestana "Punto de encuentro").
export const getMeetingPoint = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await findMeetingPointForActor(req.body) });
});

export const getMeetingSuggestions = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await findMeetingSuggestionsForActor(req.body) });
});

export const getMeetingRoutes = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await getMeetingRoutesForActor(req.body) });
});

// Seccion "Area C" del Mapa (pestanias Pagado/No pagado, ver checkAreaCEntries en
// vehicle.service.js - las entradas se registran solas al consultar live-positions).
export const listAreaCEntries = asyncHandler(async (req, res) => {
  const entries = await listAreaCEntriesForActor();
  res.status(200).json({ success: true, data: { entries } });
});

// Alertas de Area C sin pagar - para la campanita de notificaciones del front.
export const listUnpaidAreaCEntries = asyncHandler(async (req, res) => {
  const entries = await listUnpaidAreaCEntriesForActor(req.user);
  res.status(200).json({ success: true, data: { entries } });
});

// Marca (o desmarca) una entrada de Area C como pagada, con opcionalmente una foto
// del comprobante (ver areaCEntryUpload.js) - seccion "Area C" del Mapa.
export const resendAreaCEntryNotice = asyncHandler(async (req, res) => {
  const result = await resendAreaCEntryNoticeForActor(req.params.id);
  res.status(200).json({ success: true, data: result });
});

export const updateAreaCEntry = asyncHandler(async (req, res) => {
  const entry = await updateAreaCEntryForActor(req.params.id, req.body, req.file);
  res.status(200).json({ success: true, data: { entry } });
});

// Elimina una entrada de Area C que no queremos guardar (Mapa > Area C, el front pide
// confirmacion antes) - ver deleteAreaCEntryForActor.
export const deleteAreaCEntry = asyncHandler(async (req, res) => {
  const result = await deleteAreaCEntryForActor(req.params.id);
  res.status(200).json({ success: true, data: result });
});

// Medida de optimizacion de costos (ver cleanupOldAreaCEntries en vehicle.service.js) -
// pensado para dispararse desde afuera con un scheduler externo, mismo criterio que
// /users/location-pings/cleanup.
export const cleanupAreaCEntries = asyncHandler(async (req, res) => {
  const result = await cleanupOldAreaCEntries();
  res.status(200).json({ success: true, data: result });
});

// Excesos de velocidad (ver checkSpeedingEvents en vehicle.service.js) - para la
// campanita de notificaciones del front.
export const listSpeedingEvents = asyncHandler(async (req, res) => {
  const events = await listSpeedingEventsForActor(req.user, req.query);
  res.status(200).json({ success: true, data: { events } });
});

// Los excesos del propio usuario (chofer): su aviso de velocidad.
export const listMySpeedingEvents = asyncHandler(async (req, res) => {
  const events = await listMySpeedingEventsForActor(req.user);
  res.status(200).json({ success: true, data: { events } });
});

// Resumen por dia y por vehiculo para los acordeones de Control de Flota.
export const getSpeedingSummary = asyncHandler(async (req, res) => {
  const summary = await getSpeedingSummaryForActor(req.user);
  res.status(200).json({ success: true, data: { summary } });
});

// Medida de optimizacion de costos (ver cleanupOldSpeedingEvents en
// vehicle.service.js) - mismo criterio que cleanupAreaCEntries.
export const cleanupSpeedingEvents = asyncHandler(async (req, res) => {
  const result = await cleanupOldSpeedingEvents();
  res.status(200).json({ success: true, data: result });
});

export const getById = asyncHandler(async (req, res) => {
  const vehicle = await getVehicleByIdForActor(req.params.id, req.user);
  res.status(200).json({ success: true, data: { vehicle } });
});

export const update = asyncHandler(async (req, res) => {
  const vehicle = await updateVehicleForActor(req.params.id, req.body, req.files);
  emitHubEvent({ entidad: "vehiculo", entidadId: req.params.id, accion: "editar", actor: req.user, despues: vehicle, camposEnviados: Object.keys(req.body ?? {}) });
  res.status(200).json({ success: true, data: { vehicle } });
});

export const remove = asyncHandler(async (req, res) => {
  await deleteVehicleForActor(req.params.id);
  emitHubEvent({ entidad: "vehiculo", entidadId: req.params.id, accion: "borrar", actor: req.user });
  res.status(204).send();
});

export const registerKm = asyncHandler(async (req, res) => {
  const vehicle = await registerKmForActor(req.params.id, req.body, req.user.id);
  res.status(200).json({ success: true, data: { vehicle } });
});

export const refreshKmGps = asyncHandler(async (req, res) => {
  const result = await refreshVehicleKmForActor(req.params.id);
  res.status(200).json({ success: true, data: result });
});

export const listMantenimientos = asyncHandler(async (req, res) => {
  const mantenimientos = await listMantenimientosForActor(req.params.id);
  res.status(200).json({ success: true, data: { mantenimientos } });
});

export const removeMantenimiento = asyncHandler(async (req, res) => {
  await deleteMantenimientoForActor(req.params.id, req.params.mantenimientoId);
  res.status(204).send();
});
