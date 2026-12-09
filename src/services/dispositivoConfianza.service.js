import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { findUserById, findUserByIdWithPassword } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { signSessionToken } from "../utils/jwt.js";
import { comparePassword } from "../utils/password.js";
import { toUserResponse } from "./user.service.js";

// Acceso con huella / Face ID / PIN del movil (ver model DispositivoConfianza). El telefono comprueba la biometria y recien ahi
// entrega el token guardado en su almacen seguro; aca se valida el token y se da una sesion normal (2 h chofer, 12 h oficina).

const DIA_MS = 24 * 60 * 60 * 1000;

// Chofer: 30 dias sin usarlo y como mucho 90 desde que lo activo. Resto (oficina y clientes, que ven mas datos): 7 y 30.
export const plazosDispositivo = (cargo) =>
  cargo === "CHOFER" ? { inactividadMs: 30 * DIA_MS, maximoMs: 90 * DIA_MS } : { inactividadMs: 7 * DIA_MS, maximoMs: 30 * DIA_MS };

// Minutos en que el token anterior todavia vale (la respuesta con el nuevo pudo perderse por falta de red).
export const GRACIA_ROTACION_MS = 2 * 60 * 1000;
export const MAX_DISPOSITIVOS = 5;

const ACCESO_INVALIDO = "El acceso con huella ya no es valido en este dispositivo. Inicia sesion con tu contrasena.";

const hash = (token) => createHash("sha256").update(String(token)).digest("hex");
const nuevoToken = () => randomBytes(32).toString("base64url");
const mismoHash = (token, guardado) => {
  if (!guardado) return false;
  const a = Buffer.from(hash(token));
  const b = Buffer.from(guardado);
  return a.length === b.length && timingSafeEqual(a, b);
};

// Por que un dispositivo ya no sirve (null = sirve). Reglas puras para poder probarlas sin base.
export const motivoInvalido = (dispositivo, user, ahora = new Date()) => {
  if (!dispositivo || dispositivo.revocadoEn) return "revocado";
  if (!user) return "sin-usuario";
  if (dispositivo.expiraEn <= ahora) return "vencido";
  if (ahora.getTime() - dispositivo.ultimoUso.getTime() > plazosDispositivo(dispositivo.cargo).inactividadMs) return "inactivo";
  if (user.cargo !== dispositivo.cargo) return "cargo";
  // Cambio de contrasena (propio o de la oficina) despues de activarlo: corta tambien el acceso con huella.
  if (user.passwordChangedAt && user.passwordChangedAt > dispositivo.creadoEn) return "contrasena";
  return null;
};

const publico = (d) => ({ id: d.id, nombre: d.nombre, creadoEn: d.creadoEn, ultimoUso: d.ultimoUso, expiraEn: d.expiraEn });
const activos = (userId) => ({ userId, revocadoEn: null, expiraEn: { gt: new Date() } });

/** Activa el acceso con huella en el movil desde el que se pide. Pide la contrasena: una sesion robada no alcanza para quedarse con un acceso de 90 dias. */
export const activarDispositivo = async (userId, { password, nombre }) => {
  const user = await findUserByIdWithPassword(userId);
  if (!user || !(await comparePassword(password, user.password))) {
    throw new AppError("La contrasena no es correcta", 400);
  }
  const token = nuevoToken();
  const ahora = new Date();
  const dispositivo = await prisma.$transaction(async (tx) => {
    // Tope de dispositivos: el mas viejo deja de valer.
    const previos = await tx.dispositivoConfianza.findMany({ where: activos(userId), orderBy: { ultimoUso: "desc" }, select: { id: true } });
    const sobran = previos.slice(MAX_DISPOSITIVOS - 1).map((d) => d.id);
    if (sobran.length) await tx.dispositivoConfianza.updateMany({ where: { id: { in: sobran } }, data: { revocadoEn: ahora } });
    return tx.dispositivoConfianza.create({
      data: { userId, nombre, tokenHash: hash(token), cargo: user.cargo, expiraEn: new Date(ahora.getTime() + plazosDispositivo(user.cargo).maximoMs) },
    });
  });
  return { dispositivo: publico(dispositivo), token };
};

/** Cambia el token del dispositivo (despues de la huella en el movil) por una sesion normal y un token nuevo. */
export const accederConDispositivo = async ({ dispositivoId, token }) => {
  const dispositivo = await prisma.dispositivoConfianza.findUnique({ where: { id: dispositivoId } });
  if (!dispositivo || dispositivo.revocadoEn) throw new AppError(ACCESO_INVALIDO, 401);

  const ahora = new Date();
  const actual = mismoHash(token, dispositivo.tokenHash);
  const anterior = !actual && mismoHash(token, dispositivo.tokenAnteriorHash);
  if (!actual && !anterior) throw new AppError(ACCESO_INVALIDO, 401);

  if (anterior && !(dispositivo.rotadoEn && ahora.getTime() - dispositivo.rotadoEn.getTime() <= GRACIA_ROTACION_MS)) {
    // Un token ya cambiado vuelve a aparecer: alguien lo copio. Se cortan todos los accesos con huella de la persona.
    await prisma.dispositivoConfianza.updateMany({ where: { userId: dispositivo.userId, revocadoEn: null }, data: { revocadoEn: ahora } });
    throw new AppError(ACCESO_INVALIDO, 401);
  }

  const user = await prisma.user.findUnique({ where: { id: dispositivo.userId }, select: { id: true, cargo: true, estado: true, passwordChangedAt: true } });
  const motivo = motivoInvalido(dispositivo, user, ahora);
  if (motivo) {
    await prisma.dispositivoConfianza.update({ where: { id: dispositivo.id }, data: { revocadoEn: ahora } });
    throw new AppError(ACCESO_INVALIDO, 401);
  }
  if (user.estado === "INACTIVO") throw new AppError("Tu cuenta esta inactiva. Contacta a un administrador.", 403);

  // Rotacion condicionada al hash que se leyo: dos pedidos a la vez con el mismo token no obtienen los dos un token valido.
  const siguiente = nuevoToken();
  const { count } = await prisma.dispositivoConfianza.updateMany({
    where: { id: dispositivo.id, revocadoEn: null, tokenHash: dispositivo.tokenHash },
    data: actual
      ? { tokenHash: hash(siguiente), tokenAnteriorHash: dispositivo.tokenHash, rotadoEn: ahora, ultimoUso: ahora }
      : { tokenHash: hash(siguiente), ultimoUso: ahora },
  });
  if (count !== 1) throw new AppError(ACCESO_INVALIDO, 401);

  return {
    user: await toUserResponse(await findUserById(user.id)),
    token: signSessionToken(user),
    dispositivo: { id: dispositivo.id, token: siguiente, expiraEn: dispositivo.expiraEn },
  };
};

export const listarDispositivos = async (userId) =>
  (await prisma.dispositivoConfianza.findMany({ where: activos(userId), orderBy: { ultimoUso: "desc" } })).map(publico);

/** Quita un dispositivo de la persona (o todos si no se indica cual). Devuelve cuantos se quitaron. */
export const revocarDispositivos = async (userId, dispositivoId) => {
  const { count } = await prisma.dispositivoConfianza.updateMany({
    where: { userId, revocadoEn: null, ...(dispositivoId ? { id: dispositivoId } : {}) },
    data: { revocadoEn: new Date() },
  });
  if (dispositivoId && count === 0) throw new AppError("Dispositivo no encontrado", 404);
  return count;
};
