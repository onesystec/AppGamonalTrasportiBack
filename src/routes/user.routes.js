import { Router } from "express";
import {
  cleanupLocationPingsHandler,
  create,
  fusionHandler,
  fusionPreviewHandler,
  getById,
  getMyGpsRespaldoHandler,
  getReturnEtaHandler,
  hubCargaInicialHandler,
  hubPersonalSimularHandler,
  hubPersonalSincronizarHandler,
  getRouteHistoryHandler,
  list,
  listDispositivosUsuarioHandler,
  listLocations,
  postMyGpsRespaldoLocationHandler,
  registerPushTokenHandler,
  remove,
  revocarDispositivosUsuarioHandler,
  setMyGpsRespaldoHandler,
  unregisterPushTokenHandler,
  update,
  updateMyLocationHandler,
  updateMyLocationPermissionHandler,
  updateMyReperibilidadHandler,
  uploadAvatar,
} from "../controllers/user.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize, authorizeSelfOrRoles } from "../middlewares/authorize.js";
import { userAvatarUpload } from "../middlewares/userAvatarUpload.js";
import { validate } from "../middlewares/validate.js";
import {
  createUserSchema,
  fusionSchema,
  gpsRespaldoSchema,
  idParamSchema,
  registerPushTokenSchema,
  routeHistoryParamSchema,
  unregisterPushTokenSchema,
  updateLocationPermissionSchema,
  updateLocationSchema,
  updateReperibilidadSchema,
  updateUserSchema,
} from "../validators/user.validator.js";

const router = Router();

router.use(authenticate);

router.get("/", authorize("OWNER", "ADMIN", "RRHH"), list);

// Rutas especificas de ubicacion: deben ir antes de "/:id" para que Express no las
// confunda con el parametro dinamico (ej. GET /ubicaciones no debe matchear GET /:id).
router.patch("/me/ubicacion", validate(updateLocationSchema), updateMyLocationHandler);
router.patch(
  "/me/ubicacion-permiso",
  validate(updateLocationPermissionSchema),
  updateMyLocationPermissionHandler
);
router.patch(
  "/me/reperibilidad",
  validate(updateReperibilidadSchema),
  updateMyReperibilidadHandler
);
router.get("/me/gps-respaldo", getMyGpsRespaldoHandler);
router.patch("/me/gps-respaldo", validate(gpsRespaldoSchema), setMyGpsRespaldoHandler);
router.post("/me/gps-respaldo/ubicacion", validate(updateLocationSchema), postMyGpsRespaldoLocationHandler);
router.get("/ubicaciones", authorize("OWNER", "ADMIN"), listLocations);

// Token de dispositivo para notificaciones push (ver pushNotification.service.js) -
// cualquier usuario logueado (no solo OWNER/ADMIN), pensado para futuros avisos
// especificos de chofer ademas de las alertas de Area C/velocidad de hoy.
router.post("/me/push-token", validate(registerPushTokenSchema), registerPushTokenHandler);
router.delete("/me/push-token", validate(unregisterPushTokenSchema), unregisterPushTokenHandler);

// Medida de optimizacion de costos (borra historial de LocationPing viejo, ver
// LOCATION_PING_RETENTION_DAYS en env.js) - solo OWNER, es un borrado en bloque e
// irreversible. Pensado para dispararse a demanda (manualmente o con un scheduler
// externo), ver README seccion "Monitoreo y costos".
router.post("/location-pings/cleanup", authorize("OWNER"), cleanupLocationPingsHandler);

// Personal interno desde GMNL Logistic (solo Admin): simular, sincronizar ya y carga inicial ({ aplicar: true, excluir: [ids] }).
router.get("/hub/personal", authorize("OWNER"), hubPersonalSimularHandler);
router.post("/hub/personal/sincronizar", authorize("OWNER"), hubPersonalSincronizarHandler);
router.post("/hub/carga-inicial", authorize("OWNER"), hubCargaInicialHandler);

router.get(
  "/:id",
  validate(idParamSchema, "params"),
  authorizeSelfOrRoles("OWNER", "ADMIN", "RRHH"),
  getById
);

// A demanda desde el mapa (solo el chofer libre abierto/seleccionado, no todos en cada poll).
router.get(
  "/:id/eta-regreso",
  authorize("OWNER", "ADMIN"),
  validate(idParamSchema, "params"),
  getReturnEtaHandler
);

// Ruta real que hizo un chofer un dia puntual (ver LocationPing) - a demanda, solo
// cuando OWNER/ADMIN quiere revisar un dia especifico, no en cada poll del mapa en vivo.
router.get(
  "/:id/ruta/:year(\\d{4})/:month(\\d{1,2})/:day(\\d{1,2})",
  authorize("OWNER", "ADMIN"),
  validate(routeHistoryParamSchema, "params"),
  getRouteHistoryHandler
);

// Crear cuentas: solo el Admin (OWNER). Responsables y Recursos Humanos ya no dan de alta usuarios.
router.post("/", authorize("OWNER", "ADMIN"), validate(createUserSchema), create);

router.patch(
  "/:id",
  validate(idParamSchema, "params"),
  authorizeSelfOrRoles("OWNER", "ADMIN", "RRHH"),
  validate(updateUserSchema),
  update
);

router.delete(
  "/:id",
  validate(idParamSchema, "params"),
  authorize("OWNER", "ADMIN"),
  remove
);

// Accesos con huella / Face ID y fichas duplicadas: el Admin, los de cualquiera; el Responsable, solo los de choferes (se comprueba dentro).
router.get("/:id/dispositivos", validate(idParamSchema, "params"), authorize("OWNER", "ADMIN"), listDispositivosUsuarioHandler);
router.delete("/:id/dispositivos", validate(idParamSchema, "params"), authorize("OWNER", "ADMIN"), revocarDispositivosUsuarioHandler);
router.get("/:id/fusion/preview", validate(idParamSchema, "params"), authorize("OWNER", "ADMIN"), validate(fusionSchema, "query"), fusionPreviewHandler);
router.post("/:id/fusion", validate(idParamSchema, "params"), authorize("OWNER", "ADMIN"), validate(fusionSchema), fusionHandler);

router.post(
  "/:id/avatar",
  validate(idParamSchema, "params"),
  authorizeSelfOrRoles("OWNER", "ADMIN", "RRHH"),
  userAvatarUpload.single("imagen"),
  uploadAvatar
);

export default router;
