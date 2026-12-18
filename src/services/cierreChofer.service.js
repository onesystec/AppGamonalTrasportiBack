import { findRecordById, updateRecordById } from "../models/record.model.js";
import { OPEN_STATES } from "../models/compactado.model.js";
import { AppError } from "../utils/AppError.js";
import { assertAccess, getRecordByIdForActor } from "./record.service.js";
import { createFileForRecord } from "./recordFile.service.js";
import { anularRecordForActor } from "./anulacion.service.js";
import { reprogramarRecordForActor } from "./reprogramacion.service.js";

// El chofer no reprograma ni anula por su cuenta: pide hacerlo con lo que el mismo cargo (km recorridos, horas de espera, y la nueva
// fecha y hora si es una reprogramacion o la foto de la entrega al magazzino si es una anulacion) y el supervisor (Admin / Responsable)
// lo aprueba o lo rechaza. Mientras tanto el servicio no cambia de estado.

const esOficina = (actor) => actor.cargo === "OWNER" || actor.cargo === "ADMIN";
const round1 = (value) => Math.round(value * 10) / 10;

export const solicitarCierreForActor = async (actor, id, body, file) => {
  if (actor.cargo !== "CHOFER") throw new AppError("Solo el chofer puede pedir reprogramar o anular", 403);
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  if (record.driverId !== actor.id) throw new AppError("El servicio no está asignado a ti", 403);
  if (!OPEN_STATES.includes(record.estado)) throw new AppError("El servicio ya está cerrado", 409);
  if (record.cierreSolicitado) throw new AppError("Ya hay un pedido esperando la aprobación del supervisor", 409);
  if (body.tipo === "ANULADO" && !file) throw new AppError("La foto de la entrega al magazzino es obligatoria", 400);
  if (body.tipo === "REPROGRAMADO" && !body.nuevaEta) throw new AppError("Indica el nuevo día y hora de entrega", 400);

  if (file) await createFileForRecord(actor, id, "FOTO_ENTREGA", file);
  await updateRecordById(id, {
    cierreSolicitado: {
      tipo: body.tipo,
      kmHechos: round1(body.kmHechos),
      horasEspera: round1(body.horasEspera ?? 0),
      nuevaEta: body.tipo === "REPROGRAMADO" ? body.nuevaEta.toISOString() : null,
      nota: body.nota ?? null,
      solicitadoAt: new Date().toISOString(),
      solicitadoPorId: actor.id,
    },
  });
  return getRecordByIdForActor(actor, id);
};

const cargarPendiente = async (actor, id) => {
  if (!esOficina(actor)) throw new AppError("Solo Admin y Responsables pueden aprobar o rechazar", 403);
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  assertAccess(actor, record);
  if (!record.cierreSolicitado) throw new AppError("Este servicio no tiene un pedido pendiente", 409);
  return record;
};

export const aprobarCierreForActor = async (actor, id) => {
  const record = await cargarPendiente(actor, id);
  const p = record.cierreSolicitado;
  if (p.tipo === "ANULADO") {
    await anularRecordForActor(actor, id, { kmRecorridos: p.kmHechos, nota: p.nota });
  } else {
    await reprogramarRecordForActor(actor, id, { kmHechos: p.kmHechos, eta: new Date(p.nuevaEta) });
  }
  await updateRecordById(id, { cierreSolicitado: null, ...(p.horasEspera > 0 ? { tiempoEspera: p.horasEspera } : {}) });
  return getRecordByIdForActor(actor, id);
};

export const rechazarCierreForActor = async (actor, id) => {
  await cargarPendiente(actor, id);
  await updateRecordById(id, { cierreSolicitado: null });
  return getRecordByIdForActor(actor, id);
};
