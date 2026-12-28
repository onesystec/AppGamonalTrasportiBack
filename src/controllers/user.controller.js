import { listarDispositivos, revocarDispositivos } from "../services/dispositivoConfianza.service.js";
import {
  cleanupOldLocationPings,
  createUser,
  deleteUser,
  getDriverRouteHistory,
  getReturnEtaForDriver,
  getUserById,
  listActiveDriverLocations,
  listUsers,
  registerPushToken,
  unregisterPushToken,
  updateMyLocation,
  updateMyLocationPermission,
  updateMyReperibilidad,
  updateUser,
  uploadUserAvatar,
  assertResponsableSoloChofer,
} from "../services/user.service.js";
import { fusionarChoferes, previewFusion } from "../services/fusionChoferes.service.js";
import { getMyGpsRespaldo, recordMyBackupLocation, setMyGpsRespaldo } from "../services/gpsRespaldo.service.js";
import { AppError } from "../utils/AppError.js";
import { cargaInicialPersonal, personalDesdeGmnl, simularPersonal, sincronizarPersonal } from "../services/hubPersonal.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { emitHubEvent } from "../services/hubEvents.service.js";
import { entidadDeUsuario } from "../utils/hubEvents.js";
import { buildDateRange } from "../utils/dateRange.js";

export const list = asyncHandler(async (req, res) => {
  const users = await listUsers(req.user, { cargo: req.query.cargo === "CLIENTE" ? "CLIENTE" : undefined });
  // personalDesdeGmnl: GMNL Logistic manda en el personal interno (aqui solo se crean usuarios Cliente).
  res.status(200).json({ success: true, data: { users, personalDesdeGmnl: await personalDesdeGmnl() } });
});

export const getById = asyncHandler(async (req, res) => {
  const user = await getUserById(req.user, req.params.id);
  res.status(200).json({ success: true, data: { user } });
});

export const create = asyncHandler(async (req, res) => {
  const user = await createUser(req.user, req.body);
  emitHubEvent({ entidad: entidadDeUsuario(user), entidadId: user?.id, accion: "crear", actor: req.user, despues: user });
  res.status(201).json({ success: true, data: { user } });
});

export const update = asyncHandler(async (req, res) => {
  const user = await updateUser(req.user, req.params.id, req.body);
  emitHubEvent({ entidad: entidadDeUsuario(user), entidadId: req.params.id, accion: "editar", actor: req.user, despues: user, camposEnviados: Object.keys(req.body ?? {}).filter((k) => !/pass|contras|token/i.test(k)) });
  res.status(200).json({ success: true, data: { user } });
});

export const remove = asyncHandler(async (req, res) => {
  await deleteUser(req.user, req.params.id);
  emitHubEvent({ entidad: "usuario", entidadId: req.params.id, accion: "borrar", actor: req.user });
  res.status(204).send();
});

export const uploadAvatar = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new AppError("Debes seleccionar una imagen", 400);
  }
  // tipo=logo: logo de una empresa cliente (se muestra entero, sin recortar a cuadrado).
  const user = await uploadUserAvatar(req.user, req.params.id, req.file, { logo: req.body?.tipo === "logo" });
  res.status(200).json({ success: true, data: { user } });
});

export const updateMyLocationHandler = asyncHandler(async (req, res) => {
  await updateMyLocation(req.user.id, req.body);
  res.status(200).json({ success: true });
});

export const updateMyLocationPermissionHandler = asyncHandler(async (req, res) => {
  await updateMyLocationPermission(req.user.id, req.body.denegado);
  res.status(200).json({ success: true });
});

export const updateMyReperibilidadHandler = asyncHandler(async (req, res) => {
  const user = await updateMyReperibilidad(req.user.id, req.body.noDisponible);
  res.status(200).json({ success: true, data: { user } });
});

export const registerPushTokenHandler = asyncHandler(async (req, res) => {
  await registerPushToken(req.user.id, req.body);
  res.status(200).json({ success: true });
});

export const unregisterPushTokenHandler = asyncHandler(async (req, res) => {
  await unregisterPushToken(req.user.id, req.body.token);
  res.status(200).json({ success: true });
});

export const listLocations = asyncHandler(async (req, res) => {
  const ubicaciones = await listActiveDriverLocations();
  res.status(200).json({ success: true, data: { ubicaciones } });
});

// A demanda desde el mapa: solo se pide para el chofer libre que el OWNER/ADMIN tiene
// abierto/seleccionado en ese momento, no para todos los choferes libres en cada poll.
export const getReturnEtaHandler = asyncHandler(async (req, res) => {
  const eta = await getReturnEtaForDriver(req.params.id);
  res.status(200).json({ success: true, data: { eta } });
});

export const getRouteHistoryHandler = asyncHandler(async (req, res) => {
  const { gte, lt } = buildDateRange(req.params.year, req.params.month, req.params.day);
  const puntos = await getDriverRouteHistory(req.params.id, gte, lt);
  res.status(200).json({ success: true, data: { puntos } });
});

// Medida de optimizacion de costos (ver cleanupOldLocationPings en user.service.js) -
// pensado para dispararse desde afuera con un scheduler externo (Render free se apaga
// solo, un cron en memoria no es confiable), ver README seccion "Monitoreo y costos".
export const cleanupLocationPingsHandler = asyncHandler(async (req, res) => {
  const result = await cleanupOldLocationPings();
  res.status(200).json({ success: true, data: result });
});

// GPS de respaldo del celular (ver gpsRespaldo.service.js): autorizar, consultar si hay que enviar la
// ubicacion y enviarla. Solo para el propio chofer.
export const setMyGpsRespaldoHandler = asyncHandler(async (req, res) => {
  const user = await setMyGpsRespaldo(req.user, req.body.permitido);
  res.status(200).json({ success: true, data: { user } });
});

export const getMyGpsRespaldoHandler = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await getMyGpsRespaldo(req.user) });
});

export const postMyGpsRespaldoLocationHandler = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await recordMyBackupLocation(req.user, req.body) });
});

// Fusionar un chofer duplicado (origenId, en el body o en la query) dentro de :id. Solo el Owner. La vista previa no cambia nada.
export const fusionPreviewHandler = asyncHandler(async (req, res) => {
  const data = await previewFusion(req.user, req.params.id, req.query.origenId);
  res.status(200).json({ success: true, data });
});

export const fusionHandler = asyncHandler(async (req, res) => {
  const data = await fusionarChoferes(req.user, req.params.id, req.body.origenId);
  res.status(200).json({ success: true, data });
});

// Accesos con huella / Face ID de un usuario (Admin; Responsable solo de choferes).
export const listDispositivosUsuarioHandler = asyncHandler(async (req, res) => {
  await assertResponsableSoloChofer(req.user, req.params.id);
  res.status(200).json({ success: true, data: { dispositivos: await listarDispositivos(req.params.id) } });
});

export const revocarDispositivosUsuarioHandler = asyncHandler(async (req, res) => {
  await assertResponsableSoloChofer(req.user, req.params.id);
  res.status(200).json({ success: true, data: { revocados: await revocarDispositivos(req.params.id) } });
});

// GMNL Logistic y el personal interno (solo Admin): ver que haria la sincronizacion, sincronizar ya, y la carga inicial (aqui -> GMNL).
export const hubPersonalSimularHandler = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await simularPersonal() });
});
export const hubPersonalSincronizarHandler = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await sincronizarPersonal() });
});
export const hubCargaInicialHandler = asyncHandler(async (req, res) => {
  const excluir = Array.isArray(req.body?.excluir) ? req.body.excluir.filter((x) => typeof x === "string").slice(0, 200) : [];
  res.status(200).json({ success: true, data: await cargaInicialPersonal({ aplicar: req.body?.aplicar === true, excluir }) });
});
