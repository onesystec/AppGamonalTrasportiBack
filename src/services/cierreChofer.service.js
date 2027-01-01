import { findRecordById, updateRecordById } from "../models/record.model.js";
import { OPEN_STATES } from "../models/compactado.model.js";
import { kmFacturables } from "../utils/kmFacturables.js";
import { AppError } from "../utils/AppError.js";
import { assertAccess, getRecordByIdForActor } from "./record.service.js";
import { createFileForRecord } from "./recordFile.service.js";
import { anularRecordForActor } from "./anulacion.service.js";
import { reprogramarRecordForActor } from "./reprogramacion.service.js";
import { registrarDeclaracion } from "./kmReclamo.service.js";
import { computeShiftHours } from "../utils/workHours.js";

// El chofer no reprograma ni anula por su cuenta: pide hacerlo con lo que el mismo cargo (km recorridos, salida y fin, horas de
// espera, la nueva fecha y hora si es una reprogramacion y, si quiere, una foto) y el supervisor (Admin / Responsable) lo aprueba o lo
// rechaza. Mientras tanto el servicio no cambia de estado. Al aprobarlo, el servicio se anula o reprograma enseguida y los km quedan
// por aprobar aparte (ver kmReclamo.service.js): no cuentan hasta entonces.

const esOficina = (actor) => actor.cargo === "OWNER" || actor.cargo === "ADMIN";
const round1 = (value) => Math.round(value * 10) / 10;

export const solicitarCierreForActor = async (actor, id, body, file) => {
  if (actor.cargo !== "CHOFER") throw new AppError("Solo el chofer puede pedir reprogramar o anular", 403);
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  if (record.driverId !== actor.id) throw new AppError("El servicio no está asignado a ti", 403);
  if (!OPEN_STATES.includes(record.estado)) throw new AppError("El servicio ya está cerrado", 409);
  if (record.cierreSolicitado) throw new AppError("Ya hay un pedido esperando la aprobación del supervisor", 409);
  if (body.tipo === "REPROGRAMADO" && !body.nuevaEta) throw new AppError("Indica el nuevo día y hora de entrega", 400);

  if (body.salida && body.fin) {
    const shift = computeShiftHours({ inicio: body.salida, fin: body.fin, esperaMin: Math.round((body.horasEspera ?? 0) * 60) });
    if (shift.error) throw new AppError(shift.error, 400);
  }

  if (file) await createFileForRecord(actor, id, "FOTO_ENTREGA", file);
  await updateRecordById(id, {
    cierreSolicitado: {
      tipo: body.tipo,
      kmHechos: round1(body.kmHechos),
      horasEspera: round1(body.horasEspera ?? 0),
      nuevaEta: body.tipo === "REPROGRAMADO" ? body.nuevaEta.toISOString() : null,
      nota: body.nota ?? null,
      salida: body.salida ? body.salida.toISOString() : null,
      fin: body.fin ? body.fin.toISOString() : null,
      hasta: body.hasta ?? null,
      lat: body.lat ?? null,
      lng: body.lng ?? null,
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
    await anularRecordForActor(actor, id, { kmRecorridos: 0, nota: p.nota }, { sinReclamo: true });
  } else {
    await reprogramarRecordForActor(actor, id, { kmHechos: 0, eta: new Date(p.nuevaEta) }, { sinReclamo: true });
  }
  await updateRecordById(id, { cierreSolicitado: null });
  if (p.kmHechos > 0 || p.horasEspera > 0) {
    await registrarDeclaracion(
      id,
      { km: p.kmHechos, esperaHoras: p.horasEspera, salida: p.salida, fin: p.fin, hasta: p.hasta, lat: p.lat, lng: p.lng, nota: p.nota },
      { tipo: p.tipo, origen: "PEDIDO", porId: p.solicitadoPorId, kmPlanificados: kmFacturables(record) }
    );
  }
  return getRecordByIdForActor(actor, id);
};

export const rechazarCierreForActor = async (actor, id) => {
  await cargarPendiente(actor, id);
  await updateRecordById(id, { cierreSolicitado: null });
  return getRecordByIdForActor(actor, id);
};
