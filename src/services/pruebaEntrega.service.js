import { prisma } from "../config/prisma.js";
import { nombreCompleto, pideFirma } from "../constants/pruebaEntrega.js";
import { findGroupMembers, OPEN_STATES } from "../models/compactado.model.js";
import { findRecordById } from "../models/record.model.js";
import { AppError } from "../utils/AppError.js";
import { assertAccess } from "./record.service.js";
import { originalDe } from "./relevoCliente.service.js";

// Prueba de entrega (nombre de quien firma la bolla) de los servicios DHL que llegaron por una app conectada. Se guarda ANTES de terminar el servicio,
// sobre el servicio original (si el paquete paso de un chofer a otro, es el que la otra app conoce). Una vez registrada no se vuelve a pedir.

// El servicio original de este registro si pide el nombre y todavia no lo tiene; null si no.
const faltaPrueba = async (record) => {
  // Quien paso el paquete no lo entrega: el nombre lo pide quien lo recibio.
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

// Nombres que faltan antes de terminar este servicio; en un viaje compacto, cada servicio del viaje que lo pida (cada uno tiene su destinatario).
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

export const guardarPruebaEntrega = async (actor, id, { recibidoPor, motivo }) => {
  const record = await servicio(actor, id);
  const originalId = await faltaPrueba(record);
  // Ya registrada (o no se pide): no se toca lo que haya.
  if (!originalId) return { guardada: false };
  if (!motivo && !nombreCompleto(recibidoPor)) throw new AppError("Escribe nombre y apellido de quien firmo la bolla", 400);

  try {
    await prisma.pruebaEntrega.create({ data: { recordId: originalId, recibidoPor: recibidoPor || null, motivo: motivo ?? null } });
  } catch (err) {
    // Dos envios a la vez: vale el primero.
    if (err?.code === "P2002") return { guardada: false };
    // El error de Prisma puede traer el nombre escrito: se registra solo su codigo.
    console.error("[prueba-entrega] no se pudo guardar:", err?.code ?? err?.name);
    throw new AppError("No se pudo guardar el nombre. Vuelve a intentarlo.", 503);
  }
  return { guardada: true };
};
