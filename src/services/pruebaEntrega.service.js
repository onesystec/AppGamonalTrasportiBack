import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { prisma } from "../config/prisma.js";
import { nombreCompleto, pideFirma } from "../constants/pruebaEntrega.js";
import { findGroupMembers, OPEN_STATES } from "../models/compactado.model.js";
import { findRecordById } from "../models/record.model.js";
import { AppError } from "../utils/AppError.js";
import { assertAccess } from "./record.service.js";
import { originalDe } from "./relevoCliente.service.js";
import { deleteObject, uploadObject } from "./storage.service.js";

// Prueba de entrega (nombre y firma de quien recibe) de los servicios DHL que llegaron por una app conectada. Se guarda ANTES de terminar el servicio,
// sobre el servicio original (si el paquete paso de un chofer a otro, es el que la otra app conoce). Una vez registrada no se vuelve a pedir.

// El servicio original de este registro si pide firma y todavia no la tiene; null si no.
const faltaPrueba = async (record) => {
  // Quien paso el paquete no lo entrega: la firma la pide quien lo recibio.
  if (!OPEN_STATES.includes(record.estado) || record.continuaciones?.length) return null;
  const originalId = await originalDe(record.id);
  const solicitud = await prisma.solicitudServicio.findFirst({
    where: { recordId: originalId, recordRemotoId: { not: null }, estado: "ACEPTADA" },
    select: { servicio: true, servicioRemoto: true },
  });
  if (!solicitud || !pideFirma(solicitud)) return null;
  const ya = await prisma.pruebaEntrega.findUnique({ where: { recordId: originalId }, select: { id: true } });
  return ya ? null : originalId;
};

const servicio = async (actor, id) => {
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  assertAccess(actor, record);
  return record;
};

// Lo que hay que hacer firmar antes de terminar este servicio; en un viaje compacto, cada servicio del viaje que lo pida (cada uno tiene su destinatario).
export const pruebasPendientes = async (actor, id) => {
  const record = await servicio(actor, id);
  const miembros = record.compactadoId
    ? await Promise.all((await findGroupMembers(record.compactadoId)).map((m) => (m.id === record.id ? record : findRecordById(m.id))))
    : [record];
  const pendientes = [];
  for (const m of miembros.filter(Boolean)) {
    if (await faltaPrueba(m)) pendientes.push({ id: m.id, codigo: m.codigo, destinazione: m.destinazione });
  }
  return pendientes;
};

// Siempre WebP sobre fondo blanco y chica. Se rechaza lo que no sea una imagen o no tenga ningun trazo.
export const prepararFirma = async (buffer) => {
  let salida;
  let oscuro;
  try {
    salida = await sharp(buffer, { limitInputPixels: 4_000_000 })
      .flatten({ background: "#ffffff" })
      .resize({ width: 600, height: 400, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    // El punto mas oscuro de la imagen: en una firma en blanco no hay ninguno.
    oscuro = Math.min(...(await sharp(salida).stats()).channels.slice(0, 3).map((c) => c.min));
  } catch {
    throw new AppError("La firma no es una imagen valida", 400);
  }
  if (oscuro > 160) throw new AppError("La firma esta vacia", 400);
  return salida;
};

export const guardarPruebaEntrega = async (actor, id, { recibidoPor, motivo }, file) => {
  const record = await servicio(actor, id);
  const originalId = await faltaPrueba(record);
  // Ya registrada (o no se pide): no se toca lo que haya.
  if (!originalId) return { guardada: false };
  if (file && !nombreCompleto(recibidoPor)) throw new AppError("Escribe nombre y apellido de quien recibe", 400);
  if (!file && !motivo) throw new AppError("Falta la firma o el motivo por el que nadie firmo", 400);

  const pruebaId = randomUUID();
  let firmaKey = null;
  if (file) {
    firmaKey = `records/${originalId}/FIRMA-${pruebaId}.webp`;
    await uploadObject(firmaKey, await prepararFirma(file.buffer), "image/webp");
  }
  try {
    await prisma.pruebaEntrega.create({ data: { id: pruebaId, recordId: originalId, recibidoPor: recibidoPor || null, motivo: file ? null : motivo, firmaKey } });
  } catch (err) {
    if (firmaKey) await deleteObject(firmaKey).catch(() => {});
    // Dos envios a la vez: vale el primero.
    if (err?.code === "P2002") return { guardada: false };
    // El error de Prisma puede traer el nombre escrito: se registra solo su codigo.
    console.error("[prueba-entrega] no se pudo guardar:", err?.code ?? err?.name);
    throw new AppError("No se pudo guardar la firma. Vuelve a intentarlo.", 503);
  }
  return { guardada: true };
};
