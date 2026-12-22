import { Router } from "express";
import {
  cleanupAreaCEntries,
  deleteAreaCEntry,
  cleanupSpeedingEvents,
  create,
  getById,
  getEtaToDestination,
  getMeetingPoint,
  getMeetingRoutes,
  getMeetingSuggestions,
  getPushStatus,
  sendPushTest,
  getSpeedingSummary,
  getVelocityFleetUsage,
  list,
  listAreaCEntries,
  listCurrentServices,
  listLivePositions,
  listMantenimientos,
  listMySpeedingEvents,
  listSpeedingEvents,
  listUnpaidAreaCEntries,
  refreshKmGps,
  registerKm,
  resendAreaCEntryNotice,
  remove,
  removeMantenimiento,
  setMapaVisibility,
  setClienteVisibility,
  syncVehiclesFromVelocityFleet,
  update,
  updateAreaCEntry,
} from "../controllers/vehicle.controller.js";
import { areaCEntryUpload } from "../middlewares/areaCEntryUpload.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { validate } from "../middlewares/validate.js";
import { vehicleUpload } from "../middlewares/vehicleUpload.js";
import { hubSyncActivo, simularFlota, sincronizarConHub } from "../services/hubSync.service.js";
import { AppError } from "../utils/AppError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import {
  createVehicleSchema,
  etaToDestinationSchema,
  idParamSchema,
  mantenimientoIdParamSchema,
  mapaVisibilidadSchema,
  clienteVisibilidadSchema,
  meetingPointSchema,
  meetingRoutesSchema,
  meetingSuggestionsSchema,
  registerKmSchema,
  speedingEventsQuerySchema,
  updateAreaCEntrySchema,
  updateVehicleSchema,
} from "../validators/vehicle.validator.js";

const router = Router();

const uploadVehicleFiles = vehicleUpload.fields([
  { name: "imagen", maxCount: 1 },
  { name: "libreto", maxCount: 1 },
  { name: "assicurazione", maxCount: 1 },
]);

router.use(authenticate);

// Lista: el chofer recibe solo id/targa/modelo (para los formularios), la oficina la ficha completa.
router.get("/", list);
// "live-positions" no matchea el UUID de "/:id" de abajo, pero igual va antes por
// las dudas (mismo criterio que "/pending"/"/search" en record.routes.js).
// Posicion en vivo de toda la flota: solo oficina.
router.get("/live-positions", authorize("OWNER", "ADMIN"), listLivePositions);
// Flota desde GMNL Logistic (ver hubSync.service.js): GET = que haria la sincronizacion ahora, sin cambiar nada (sirve con HUB_SYNC
// apagado, solo hace falta HUB_URL y la clave); POST = sincronizar ya (solo con HUB_SYNC=1).
router.get("/hub-sync", authorize("OWNER", "ADMIN"), asyncHandler(async (_req, res) => {
  try {
    res.status(200).json({ success: true, data: await simularFlota() });
  } catch (e) {
    throw new AppError(`No se pudo leer la flota de GMNL: ${e.message}`, 502);
  }
}));
router.post("/hub-sync", authorize("OWNER", "ADMIN"), asyncHandler(async (_req, res) => {
  if (!hubSyncActivo()) throw new AppError("La sincronizacion con GMNL esta apagada (HUB_SYNC=1)", 409);
  const r = await sincronizarConHub({ forzar: true });
  if (!r) throw new AppError("No se pudo sincronizar con GMNL: revisa los registros del servidor", 502);
  res.status(200).json({ success: true, data: r });
}));
// De quien es cada vehiculo ahora (el servicio actual y su chofer), para el Mapa.
router.get("/servicios-actuales", authorize("OWNER", "ADMIN"), listCurrentServices);
// Monitoreo de uso/costos de Velocity Fleet: solo OWNER/ADMIN (info interna, no un
// dato operativo que necesite ver un chofer).
router.get("/velocity-fleet-usage", authorize("OWNER", "ADMIN"), getVelocityFleetUsage);
// Diagnostico de notificaciones push: confirma si FIREBASE_SERVICE_ACCOUNT_JSON quedo
// bien configurado en Render sin tener que buscar en los logs.
router.get("/push-status", authorize("OWNER", "ADMIN"), getPushStatus);
// Prueba de notificaciones: el aviso llega solo a los dispositivos de quien lo pide.
router.post("/push-test", authorize("OWNER", "ADMIN"), sendPushTest);
// Buscador de targa del Mapa: ETA a un destino escrito a mano. OWNER/ADMIN (mismo
// publico que ve el Mapa completo).
router.post(
  "/eta-a-destino",
  authorize("OWNER", "ADMIN"),
  validate(etaToDestinationSchema),
  getEtaToDestination
);
// Punto de encuentro de dos vehiculos (Mapa): donde llegan al mismo tiempo, con sitios sugeridos para parar. OWNER/ADMIN.
router.post("/punto-encuentro", authorize("OWNER", "ADMIN"), validate(meetingPointSchema), getMeetingPoint);
router.post("/punto-encuentro/sugerencias", authorize("OWNER", "ADMIN"), validate(meetingSuggestionsSchema), getMeetingSuggestions);
router.post("/punto-encuentro/rutas", authorize("OWNER", "ADMIN"), validate(meetingRoutesSchema), getMeetingRoutes);
// Seccion "Area C" del Mapa (pestanias Pagado/No pagado) + alertas sin pagar
// (campanita) + marcar pagada (con comprobante opcional) + limpieza (medida de
// optimizacion de costos, ver AREA_C_ENTRY_RETENTION_DAYS en env.js - solo OWNER, es
// un borrado en bloque e irreversible, mismo criterio que /users/location-pings/cleanup).
router.get("/area-c-entries", authorize("OWNER", "ADMIN", "RRHH"), listAreaCEntries);
router.get("/area-c-entries/unpaid", authorize("OWNER", "ADMIN", "RRHH"), listUnpaidAreaCEntries);
router.post("/area-c-entries/cleanup", authorize("OWNER"), cleanupAreaCEntries);
router.post("/area-c-entries/:id/reavisar", authorize("OWNER", "RRHH"), validate(idParamSchema, "params"), resendAreaCEntryNotice);
router.patch(
  "/area-c-entries/:id",
  authorize("OWNER", "ADMIN", "RRHH"),
  validate(idParamSchema, "params"),
  areaCEntryUpload.single("comprobante"),
  validate(updateAreaCEntrySchema),
  updateAreaCEntry
);
router.delete(
  "/area-c-entries/:id",
  authorize("OWNER", "ADMIN", "RRHH"),
  validate(idParamSchema, "params"),
  deleteAreaCEntry
);
// Excesos de velocidad (campanita) + su limpieza (medida de optimizacion de costos,
// ver SPEEDING_EVENT_RETENTION_DAYS en env.js) - mismo criterio que Area C arriba.
router.get(
  "/speeding-events",
  authorize("OWNER", "ADMIN"),
  validate(speedingEventsQuerySchema, "query"),
  listSpeedingEvents
);
router.get("/speeding-events/summary", authorize("OWNER", "ADMIN"), getSpeedingSummary);
// Lo suyo, para cualquier usuario que maneja: sus excesos de los ultimos 7 dias.
router.get("/speeding-events/mine", listMySpeedingEvents);
router.post("/speeding-events/cleanup", authorize("OWNER"), cleanupSpeedingEvents);
// Importa a demanda las targas de Velocity Fleet que todavia no tengan ficha en la
// app (boton en Vehiculos) - solo OWNER: crea vehiculos reales con area SIN_ASIGNAR,
// no una alerta descartable, y no queremos que un ADMIN "de area" importe vehiculos
// fuera de su area sin querer.
router.post("/sync-from-velocity-fleet", authorize("OWNER"), syncVehiclesFromVelocityFleet);
// Mostrar u ocultar en el Mapa uno o varios vehiculos (antes de "/:id").
// Que vehiculos pueden ver los clientes (targa y posicion): Owner y Admin/Responsables.
router.post("/cliente-visibilidad", authorize("OWNER", "ADMIN"), validate(clienteVisibilidadSchema), setClienteVisibility);
router.post("/mapa-visibilidad", authorize("OWNER", "ADMIN"), validate(mapaVisibilidadSchema), setMapaVisibility);
// El chofer solo ve la ficha de su vehiculo (se controla en el servicio).
router.get("/:id", validate(idParamSchema, "params"), getById);

// Escritura: solo OWNER/ADMIN.
router.post("/", authorize("OWNER", "ADMIN", "RRHH"), uploadVehicleFiles, validate(createVehicleSchema), create);

router.patch(
  "/:id",
  authorize("OWNER", "ADMIN", "RRHH"),
  validate(idParamSchema, "params"),
  uploadVehicleFiles,
  validate(updateVehicleSchema),
  update
);

router.delete("/:id", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), remove);

// Seccion Mecanica: registro de KM (deja historial) y su consulta.
router.get("/:id/mantenimiento", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), listMantenimientos);
router.post(
  "/:id/mantenimiento",
  authorize("OWNER", "ADMIN"),
  validate(idParamSchema, "params"),
  validate(registerKmSchema),
  registerKm
);
// Cuenta ahora los km del GPS desde el ultimo tagliando (pide solo los dias que faltan).
router.post("/:id/km-gps", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), refreshKmGps);
router.delete(
  "/:id/mantenimiento/:mantenimientoId",
  authorize("OWNER", "ADMIN"),
  validate(mantenimientoIdParamSchema, "params"),
  removeMantenimiento
);

export default router;
