import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { AppError } from "../utils/AppError.js";
import { clavesGmnl, GMNL_USER_ID, SESION_GMNL_S, usuarioGmnl, verificarPase } from "../utils/gmnlVista.js";
import {
  changeOwnPassword,
  loginUser,
  requestPasswordReset,
  resetPassword,
  ssoLoginUser,
} from "../services/auth.service.js";
import { accederConDispositivo, activarDispositivo, listarDispositivos, revocarDispositivos } from "../services/dispositivoConfianza.service.js";
import { toUserResponse } from "../services/user.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";

export const login = asyncHandler(async (req, res) => {
  const { user, token } = await loginUser(req.body);
  res.status(200).json({ success: true, data: { user, token } });
});

// Vista de GMNL: cambia el pase firmado por GMNL por una sesion de solo lectura (ver utils/gmnlVista.js). Sin contrasena ni cuenta nueva.
export const gmnl = asyncHandler(async (req, res) => {
  const pase = verificarPase(req.body?.pase, clavesGmnl());
  if (!pase) throw new AppError("Acceso desde GMNL invalido o caducado.", 401);
  const accessToken = jwt.sign({ sub: GMNL_USER_ID, gmnl: 1, email: pase.email }, env.JWT_SECRET, { expiresIn: SESION_GMNL_S });
  res.status(200).json({ success: true, data: { user: usuarioGmnl(pase.email), accessToken } });
});

export const sso = asyncHandler(async (req, res) => {
  const { user, accessToken } = await ssoLoginUser(req.body.ticket);
  res.status(200).json({ success: true, data: { user, accessToken } });
});

export const me = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { user: await toUserResponse(req.realUser ?? req.user) } });
});

export const forgotPassword = asyncHandler(async (req, res) => {
  await requestPasswordReset(req.body.correoElectronico);
  res.status(200).json({
    success: true,
    message: "Si el correo existe, se envio un enlace para restablecer la contrasena",
  });
});

export const resetPasswordHandler = asyncHandler(async (req, res) => {
  await resetPassword(req.body.token, req.body.newPassword);
  res.status(200).json({ success: true, message: "Contrasena actualizada correctamente" });
});

export const changePassword = asyncHandler(async (req, res) => {
  // realUser: con el "modo chofer" activo req.user es una copia con otro cargo, pero la cuenta que cambia la clave es la de verdad.
  const { token } = await changeOwnPassword((req.realUser ?? req.user).id, req.body);
  res.status(200).json({ success: true, message: "Contrasena actualizada correctamente", data: { token } });
});

// ---- Acceso con huella / Face ID / PIN del dispositivo ----
// realUser: con el "modo chofer" activo req.user es una copia con otro cargo; los dispositivos son de la cuenta de verdad.
const cuenta = (req) => (req.realUser ?? req.user).id;

export const activarDispositivoHandler = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, data: await activarDispositivo(cuenta(req), req.body) });
});

export const accesoDispositivoHandler = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await accederConDispositivo(req.body) });
});

export const listarDispositivosHandler = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { dispositivos: await listarDispositivos(cuenta(req)) } });
});

export const revocarDispositivoHandler = asyncHandler(async (req, res) => {
  await revocarDispositivos(cuenta(req), req.params.dispositivoId);
  res.status(204).send();
});
