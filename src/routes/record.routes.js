import { Router } from "express";
import {
  aceptarAsignacion,
  confirmarVehiculoAsignacion,
  vehiculosAsignacion,
  compactar,
  create,
  descompactar,
  exportRecords,
  getById,
  getLiveEta,
  list,
  listByDay,
  listByMonth,
  listPending,
  listSinAsignar,
  listUltimosAplicativos,
  listSummaryByMonth,
  recordChanges,
  recorridoReal,
  listByYear,
  ajustarKmViaje,
  circuitoMapa,
  deshacerReprogramacion,
  reprogramacionKmGps,
  anotarKmReprogramado,
  reprogramacionPrevia,
  reprogramar,
  anular,
  confirmarRetiro,
  solicitarCierre,
  aprobarCierre,
  rechazarCierre,
  fijarKmPago,
  sinSustentar,
  listCompactables,
  listSyncFailures,
  remove,
  reordenarCompactado,
  search,
  setExcepcion,
  update,
  updateDeclaraciones,
} from "../controllers/record.controller.js";
import { create as createFile, list as listFiles, reinviaBolla } from "../controllers/recordFile.controller.js";
import { get as getRicezione, save as saveRicezione } from "../controllers/pruebaEntrega.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { upload, uploadFirma } from "../middlewares/upload.js";
import { validate } from "../middlewares/validate.js";
import { ricezioneSchema } from "../validators/pruebaEntrega.validator.js";
import { progressQuerySchema } from "../validators/meta.validator.js";
import {
  confirmarVehiculoAsignacionSchema,
  compactadoIdParamSchema,
  compactarSchema,
  kmViajeSchema,
  createRecordSchema,
  exportRecordsQuerySchema,
  declaracionesSchema,
  excepcionSchema,
  idParamSchema,
  reprogramacionPreviaQuerySchema,
  reprogramarSchema,
  anularSchema,
  kmPagoSchema,
  solicitarCierreSchema,
  updateRecordSchema,
  yearMonthDayParamSchema,
  yearMonthParamSchema,
  yearParamSchema,
} from "../validators/record.validator.js";
import { bollaReenvioParamSchema, createRecordFileSchema } from "../validators/recordFile.validator.js";

const router = Router();

router.use(authenticate);

router.get("/", list);

// "pending"/"search" no matchean el constraint numerico de las rutas de abajo, pero
// igual deben registrarse antes de "/:id" (mas abajo) para no chocar con el UUID.
router.get("/pending", listPending);
// Servicios sin chofer o sin vehiculo, de cualquier fecha (panel "Por asignar" del Registro de la oficina).
router.get("/sin-asignar", authorize("OWNER", "ADMIN"), listSinAsignar);
// Ultimo Milano / Roma de cada chofer, para ofrecerlo al asignar un servicio DHL.
router.get("/ultimos-aplicativos", authorize("OWNER", "ADMIN"), listUltimosAplicativos);
router.get("/search", search);
router.get("/sin-sustentar", validate(progressQuerySchema, "query"), sinSustentar);
// Servicios compactados (varios servicios de un chofer en un solo viaje): solo Admin/Responsable.
router.get("/sync-fallidos", authorize("OWNER", "ADMIN"), listSyncFailures);
router.get("/compactar/sugerencias", authorize("OWNER", "ADMIN"), listCompactables);
router.post("/compactar", authorize("OWNER", "ADMIN"), validate(compactarSchema), compactar);
router.patch(
  "/compactar/:compactadoId",
  authorize("OWNER", "ADMIN"),
  validate(compactadoIdParamSchema, "params"),
  validate(compactarSchema),
  reordenarCompactado
);
router.put(
  "/compactar/:compactadoId/km",
  authorize("OWNER", "ADMIN"),
  validate(compactadoIdParamSchema, "params"),
  validate(kmViajeSchema),
  ajustarKmViaje
);
router.delete(
  "/compactar/:compactadoId",
  authorize("OWNER", "ADMIN"),
  validate(compactadoIdParamSchema, "params"),
  descompactar
);
router.get(
  "/export",
  authorize("OWNER", "ADMIN"),
  validate(exportRecordsQuerySchema, "query"),
  exportRecords
);

// Dias de servicios que cambiaron (para que Registros se actualice solo, sin recargar la app).
router.get("/cambios", recordChanges);

// Rutas con constraint numerico: deben registrarse antes de "/:id" para no chocar con el UUID.
router.get(
  "/:year(\\d{4})/:month(\\d{1,2})/:day(\\d{1,2})",
  validate(yearMonthDayParamSchema, "params"),
  listByDay
);
// Resumen liviano (solo id/fechaServicio/estado) para armar el acordeon de dias sin
// traer stops/ruta/economico de cada registro. "summary" no matchea el regex de :day.
router.get(
  "/:year(\\d{4})/:month(\\d{1,2})/summary",
  validate(yearMonthParamSchema, "params"),
  listSummaryByMonth
);
router.get("/:year(\\d{4})/:month(\\d{1,2})", validate(yearMonthParamSchema, "params"), listByMonth);
router.get("/:year(\\d{4})", validate(yearParamSchema, "params"), listByYear);

router.post("/", authorize("OWNER", "ADMIN"), validate(createRecordSchema), create);

router.post("/:id/asignacion/aceptar", authorize("CHOFER"), validate(idParamSchema, "params"), aceptarAsignacion);
router.get("/:id/asignacion/vehiculos", authorize("CHOFER"), validate(idParamSchema, "params"), vehiculosAsignacion);
router.post("/:id/asignacion/vehiculo", authorize("CHOFER"), validate(idParamSchema, "params"), validate(confirmarVehiculoAsignacionSchema), confirmarVehiculoAsignacion);
router.get("/:id", validate(idParamSchema, "params"), getById);
// Circuito (lugar de espera -> retiro -> paradas -> lugar de espera) con sus tramos y el recorrido, para verlo en el mapa.
router.get("/:id/circuito", validate(idParamSchema, "params"), circuitoMapa);
// Recorrido real del vehiculo contra el plan (solo oficina).
router.get("/:id/recorrido", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), recorridoReal);

// A demanda desde el mapa (solo el servicio abierto/seleccionado, no todos en cada poll).
router.get(
  "/:id/eta-en-vivo",
  authorize("OWNER", "ADMIN"),
  validate(idParamSchema, "params"),
  getLiveEta
);

// Reprogramacion (solo Admin/Responsable): datos y sugerencias para el panel, km del GPS, reprogramar y deshacer.
router.get(
  "/:id/reprogramacion/previa",
  authorize("OWNER", "ADMIN"),
  validate(idParamSchema, "params"),
  validate(reprogramacionPreviaQuerySchema, "query"),
  reprogramacionPrevia
);
router.get("/:id/reprogramacion/km-gps", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), reprogramacionKmGps);
router.post("/:id/reprogramar", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), validate(reprogramarSchema), reprogramar);
// Fijar los km a pagar al chofer (solo Admin/Responsable); km null vuelve al calculo normal. No cambia la facturacion.
router.put("/:id/km-pago", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), validate(kmPagoSchema), fijarKmPago);
// Anular un servicio anotando los km que el chofer hizo antes (solo Admin/Responsable). Con 0 km queda anulado sin pago.
router.post("/:id/anular", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), validate(anularSchema), anular);
// Km de un servicio que ya esta reprogramado (anotarlos o corregirlos).
router.post("/:id/reprogramacion/km", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), validate(anularSchema), anotarKmReprogramado);
router.post("/:id/reprogramacion/deshacer", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), deshacerReprogramacion);

// Los switches de peajes y carburante del chofer: liviano a proposito (no sincroniza con AppSheet ni reasigna
// peajes), asi el cambio se ve al instante.
router.patch("/:id/declaraciones", validate(idParamSchema, "params"), validate(declaracionesSchema), updateDeclaraciones);

// Excepcion de la oficina: al servicio no se le exigen peajes ni combustible (con motivo).
router.patch("/:id/excepcion", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), validate(excepcionSchema), setExcepcion);

router.patch("/:id", validate(idParamSchema, "params"), validate(updateRecordSchema), update);

router.delete("/:id", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), remove);

// Archivos anidados del record.
router.post(
  "/:id/files",
  validate(idParamSchema, "params"),
  upload.single("archivo"),
  validate(createRecordFileSchema),
  createFile
);
router.post("/:id/cierre-solicitud", authorize("CHOFER"), validate(idParamSchema, "params"), upload.single("archivo"), validate(solicitarCierreSchema), solicitarCierre);
router.post("/:id/cierre-solicitud/aprobar", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), aprobarCierre);
router.post("/:id/cierre-solicitud/rechazar", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), rechazarCierre);
router.post("/:id/retiro", authorize("CHOFER"), validate(idParamSchema, "params"), upload.single("archivo"), confirmarRetiro);
router.post("/:id/files/:fileId/reinvia-bolla", validate(bollaReenvioParamSchema, "params"), reinviaBolla);
router.get("/:id/files", validate(idParamSchema, "params"), listFiles);
// Nombre de quien firma la bolla (servicios DHL que llegaron por una app conectada). Ya no se guarda la firma: el multer queda solo para las
// paginas abiertas antes del cambio, que todavia la mandan (se descarta).
router.get("/:id/ricezione", authorize("CHOFER"), validate(idParamSchema, "params"), getRicezione);
router.post("/:id/ricezione", authorize("CHOFER"), validate(idParamSchema, "params"), uploadFirma.single("firma"), validate(ricezioneSchema), saveRicezione);

export default router;
