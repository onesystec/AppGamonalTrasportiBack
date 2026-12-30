import { assertRetiroConfirmado } from "../utils/retiro.js";
import { cuentaComoHecho } from "../config/payRates.js";
import { canManageFinance } from "../utils/financeAccess.js";
import { findGroupMembers, markGroupDelivered, OPEN_STATES, setGroupKm } from "../models/compactado.model.js";
import { findRecordById, findRecordsByHorasEstado, updateRecordById } from "../models/record.model.js";
import { AppError } from "../utils/AppError.js";
import { wasWorked } from "../utils/workedRecords.js";
import { romeDay } from "../utils/romeTime.js";
import { computeShiftHours } from "../utils/workHours.js";
import { viajesAplican } from "../config/viajes.js";
import { tariffForMonth } from "../config/payRates.js";
import { planesDelViaje, repartirKm, repartoMeta } from "../utils/kmReparto.js";
import { computePayIfApproved, computeServicePay } from "./finanzas.service.js";
import { assertBollaEntrega } from "./recordFile.service.js";
import { ensureKmhPago } from "./velocidadPago.service.js";
import { sendPushToUserIds } from "./pushNotification.service.js";
import { registrarEntrega } from "./vehiculoHistorial.service.js";
import { rematchAssignmentsForVehicle } from "./assignmentRematch.service.js";
import { assertAccess, assertChoferConfirmado, spedizzioneFilterForActor, toJornada } from "./record.service.js";
import { idsDeLaOficina } from "./oficinaAvisos.service.js";
import { recordAreaKey } from "../utils/areaAccess.js";
import { attachCompactados } from "./compactadoView.service.js";
import { computeEstimacionForRecord, ensureCircuitSafe } from "./rutaEstimada.service.js";
import { refreshEstiloInBackground } from "./drivingStyle.service.js";
import { sincronizzaAperti, sincronizzaSicuro } from "./collegamentoInvio.service.js";
import { computeParadasForRecord, loadParadasForRecords, refreshParadasInBackground } from "./vehicleStops.service.js";

const isPrivileged = (actor) => actor.cargo === "OWNER" || actor.cargo === "ADMIN";

const MIN_MS = 60000;
const round1 = (value) => Math.round(value * 10) / 10;
const hoursText = (min) => `${round1(min / 60)} h`;

// Servicios que no se pueden cargar: anulados o reprogramados sin trabajo hecho no se trabajaron. El reprogramado por la
// oficina (reprogramadoAt) si: el chofer manejo hasta ahi y carga sus horas.

const STAMP_FORMAT = new Intl.DateTimeFormat("es-AR", {
  timeZone: "Europe/Rome",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const romeStamp = (date) => STAMP_FORMAT.format(new Date(date));

const notify = (record, title, body) =>
  // Best-effort: un fallo de push nunca debe romper la aprobacion.
  sendPushToUserIds([record.driverId], { title, body, data: { type: "horas", recordId: record.id } }).catch(
    () => {}
  );

// Con pago por km (desde octubre de 2026) la espera que declara el chofer pasa por la aprobacion de un responsable antes de sumar al pago.
const esperaConAprobacion = (record) => {
  const tarifa = tariffForMonth(romeDay(record.fechaServicio).slice(0, 7));
  return Boolean(tarifa.pagoPorKm && tarifa.esperaAprobada);
};
// Un servicio cuya unica "jornada" es la espera (el chofer no declara horas): lo que se revisa en la cola de Horas es esa espera.
const esSoloEspera = (record) => esperaConAprobacion(record) && !record.horaInicioReal;

// Aviso a la oficina de que hay una espera por aprobar (best-effort).
const notifyReviewers = async (record, quien, esperaMin) => {
  try {
    const ids = (await idsDeLaOficina(recordAreaKey(record))).filter((id) => id !== record.driverId);
    await sendPushToUserIds(ids, {
      title: "Espera por aprobar",
      body: `${quien} declaró ${esperaMin} min de espera en ${record.codigo}`,
      data: { type: "horas-revision", recordId: record.id },
    });
  } catch {
    // un fallo de push no debe romper el cierre del servicio
  }
};

// El chofer envia (o corrige) la jornada de su servicio: queda PENDIENTE hasta que el responsable
// la apruebe. Si la carga la hace la oficina por otro, queda aprobada directamente. Un Admin o Responsable que manejo el
// servicio declara sus horas como cualquier chofer (pendientes de revision, aprobacion automatica si todo cuadra).
export const submitHoursForActor = async (actor, id, body) => {
  await ensureKmhPago();
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  assertAccess(actor, record);
  assertChoferConfirmado(actor, record);

  if (!wasWorked(record)) {
    throw new AppError("Un servicio anulado o reprogramado no tiene horas para cargar", 409);
  }
  // Servicios compactados en un viaje: una sola jornada para todo el viaje, que se carga en el servicio principal.
  let tripMembers = null;
  if (record.compactadoId) {
    tripMembers = await findGroupMembers(record.compactadoId);
    tripMembers.forEach((member) => assertChoferConfirmado(actor, member));
    const principal = tripMembers[0];
    if (principal && principal.id !== record.id) {
      throw new AppError(`Este servicio va compactado en un viaje: las horas se cargan una sola vez, en ${principal.codigo}`, 409);
    }
  }
  const privileged = isPrivileged(actor) && record.driverId !== actor.id;
  if (!privileged && record.horasEstado === "APROBADAS") {
    throw new AppError("Estas horas ya fueron aprobadas. Si hay un error, avisa al responsable", 409);
  }

  const shift = computeShiftHours(body);
  if (shift.error) throw new AppError(shift.error, 400);

  // Traspaso entre choferes: las jornadas tienen que ser coherentes con la hora en que se paso el paquete. En un
  // viaje compacto la jornada cubre a todos sus servicios, asi que se revisan los traspasos de cada uno (por
  // ejemplo, el chofer que recibe un paquete en el camino y lo lleva junto con su propio servicio).
  const toCheck = tripMembers?.length ? tripMembers : [{ ...record, continuaciones: record.continuaciones }];
  for (const m of toCheck) {
    // Con pago por km el chofer que recibe ya no indica la hora: el servicio arranca solo y no se le piden horas.
    const sinHoraPorKm = tariffForMonth(romeDay(m.fechaServicio).slice(0, 7)).pagoPorKm;
    if (m.servicioOrigenId && !(sinHoraPorKm && !m.traspasoHora)) {
      if (!m.traspasoHora) {
        throw new AppError(
          m.id === record.id
            ? "Primero indica a que hora recibiste el paquete"
            : `Primero indica a que hora recibiste el paquete de ${m.codigo}: va en este viaje`,
          409
        );
      }
      if (body.inicio.getTime() > m.traspasoHora.getTime()) {
        throw new AppError(
          `Tu jornada tiene que empezar a la hora en que recibiste el paquete (${romeStamp(m.traspasoHora)}) o antes`,
          400
        );
      }
    }
    const handover = m.continuaciones?.[0]?.traspasoHora;
    if (handover && body.fin.getTime() < handover.getTime()) {
      throw new AppError(
        `Tu jornada no puede terminar antes de entregar el paquete (${romeStamp(handover)}). Termina cuando vuelves al lugar de espera`,
        400
      );
    }
  }

  // Viaje compacto: los km reales que anota el chofer son los de TODO el viaje; se reparten entre sus servicios
  // (lo que cada uno hizo queda en su propio kilometrosReales).
  let kmRepartidos = null;
  if (tripMembers?.length > 1 && body.kilometrosReales != null) {
    const extraIds = body.kmExtra?.servicioIds ?? [];
    if (extraIds.some((extraId) => !tripMembers.some((m) => m.id === extraId))) {
      throw new AppError("Elegiste un servicio que no es de este viaje", 400);
    }
    // El circuito del viaje tiene que estar al dia (puede haber cambiado alguna parada) antes de repartir.
    await ensureCircuitSafe(tripMembers[0].id);
    const members = await findGroupMembers(record.compactadoId);
    const { planes } = planesDelViaje(members);
    const reparto = repartirKm({
      total: body.kilometrosReales,
      servicios: members.map((m, i) => ({ id: m.id, plan: planes[i] })),
      extraIds,
    });
    const origen = reparto.servicioIds.length > 0 || body.kmExtra?.nota ? "CHOFER" : "AUTO";
    kmRepartidos = { reparto, meta: repartoMeta(reparto, { origen, nota: body.kmExtra?.nota, por: actor.id }) };
  }

  const markDelivered = body.entregado === true && !cuentaComoHecho(record);
  if (markDelivered) {
    assertRetiroConfirmado(actor, tripMembers?.length ? tripMembers : [record], record.id);
    await assertBollaEntrega(actor, tripMembers?.length ? tripMembers : [record]);
  }
  const now = new Date();
  const data = {
    ...(markDelivered ? { estado: "CONSEGNATO" } : {}),
    horaInicioReal: body.inicio,
    horaFinReal: body.fin,
    finFueraDeBase: body.finFueraDeBase === true,
    pausaMin: shift.pausaMin,
    horasDia: shift.horasDia,
    horasNoche: shift.horasNoche,
    tiempoEspera: shift.tiempoEspera,
    horasNota: null,
    ...(kmRepartidos
      ? {
          kilometrosReales: kmRepartidos.reparto.servicios.find((r) => r.id === record.id).km,
          kmReparto: kmRepartidos.meta,
        }
      : body.kilometrosReales != null
        ? { kilometrosReales: body.kilometrosReales }
        : {}),
    ...(body.comentarios ? { comentarios: body.comentarios } : {}),
    ...(privileged
      ? { horasEstado: "APROBADAS", horasRevisadasAt: now, horasRevisadaPorId: actor.id }
      : { horasEstado: "PENDIENTE", horasEnviadasAt: now, horasRevisadasAt: null, horasRevisadaPorId: null }),
  };
  // Lo que el chofer envio se conserva tal cual, aunque despues la oficina lo ajuste.
  if (!privileged) {
    data.horasDeclaradas = {
      inicio: body.inicio,
      fin: body.fin,
      esperaMin: shift.esperaMin,
      pausaMin: shift.pausaMin,
      horasDia: shift.horasDia,
      horasNoche: shift.horasNoche,
      // Si la oficina las habia devuelto, las revisa una persona otra vez (no se aprueban solas).
      reenvio: record.horasEstado === "DEVUELTAS" || Boolean(record.horasDeclaradas?.reenvio),
    };
  }

  const updated = await updateRecordById(id, data);
  // Los demas servicios del viaje reciben su parte de los km.
  if (kmRepartidos) {
    const others = kmRepartidos.reparto.servicios.filter((r) => r.id !== record.id);
    if (others.length > 0) await setGroupKm(others, record.id, kmRepartidos.meta);
  }
  // Cambiar el estado puede cambiar a que servicio pertenece un peaje o una carga de combustible.
  if (markDelivered) {
    for (const vehicleId of await registrarEntrega(actor, tripMembers?.length > 1 ? tripMembers.map((m) => m.id) : [id])) await rematchAssignmentsForVehicle(vehicleId);
    await rematchAssignmentsForVehicle(record.vehicleId);
  }
  // Terminar el viaje compacto entrega todos sus servicios.
  if (updated.compactadoId && updated.estado === "CONSEGNATO") await markGroupDelivered(updated.compactadoId);
  // App conectada (App Piazza): se le avisa el nuevo estado del servicio (y de los del viaje, si se entregaron juntos).
  void (updated.compactadoId && updated.estado === "CONSEGNATO" ? sincronizzaAperti() : sincronizzaSicuro({ recordId: id }));
  // Las paradas del vehiculo durante la jornada se calculan aparte, sin hacer esperar al chofer.
  const paradas = refreshParadasInBackground(id);
  refreshEstiloInBackground(id, { force: true });
  // Si lo que declaro el chofer esta dentro de lo planificado, se aprueba solo (cuando ya hay con que comparar).
  if (!privileged) paradas.then(() => autoApproveIfOk(id)).catch((err) => console.error("[horas] aprobacion automatica:", err.message));
  return { jornada: toJornada(updated), pago: computePayPreview(updated) };
};

// Cierre del servicio con pago por km: el chofer ya no declara horas. Marca el servicio como entregado y deja su espera (lo
// unico que declara); lo demas que se le pide (bolla, carburante, mancato) se sube aparte. Un Admin/Responsable que manejo el
// servicio lo cierra igual. Un viaje compacto se cierra una sola vez, en el servicio principal.
export const closeServiceForActor = async (actor, id, body) => {
  await ensureKmhPago();
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  assertAccess(actor, record);
  assertChoferConfirmado(actor, record);
  if (!wasWorked(record)) throw new AppError("Un servicio anulado o reprogramado no se termina", 409);

  // Viaje cuyo principal ya estaba entregado y al que se sumo un paquete recibido de otro chofer: queda algo por entregar.
  let quedanPorEntregar = false;
  if (record.compactadoId) {
    const members = await findGroupMembers(record.compactadoId);
    members.forEach((member) => assertChoferConfirmado(actor, member));
    const principal = members[0];
    quedanPorEntregar = members.some((m) => m.id !== principal?.id && m.servicioOrigenId && OPEN_STATES.includes(m.estado));
    if (principal && principal.id !== record.id) {
      // El viaje se termina en el principal; si ese ya se entrego, desde el paquete que falta se termina igual, sobre el principal.
      if (record.servicioOrigenId && cuentaComoHecho(principal) && OPEN_STATES.includes(record.estado)) {
        return closeServiceForActor(actor, principal.id, body);
      }
      throw new AppError(`Este servicio va compactado en un viaje: se termina una sola vez, en ${principal.codigo}`, 409);
    }
  }

  // La espera declarada queda PENDIENTE hasta que un responsable la apruebe; si quien cierra es de la oficina, queda aprobada. Con 0 min no hay nada que
  // aprobar. Una espera ya aprobada no la cambia el chofer (se lo pide a la oficina).
  const aprobacion = {};
  const esperaActual = Math.round((record.tiempoEspera ?? 0) * 60);
  if (esperaConAprobacion(record)) {
    if (!isPrivileged(actor) && record.horasEstado === "APROBADAS" && body.esperaMin !== esperaActual) {
      throw new AppError("La espera ya fue aprobada: si hay que cambiarla, pídeselo a la oficina", 409);
    }
    const now = new Date();
    if (body.esperaMin <= 0) {
      if (record.horasEstado && record.horasEstado !== "APROBADAS") Object.assign(aprobacion, { horasEstado: null, horasEnviadasAt: null });
    } else if (isPrivileged(actor)) {
      Object.assign(aprobacion, { horasEstado: "APROBADAS", horasRevisadasAt: now, horasRevisadaPorId: actor.id, horasNota: null });
    } else if (record.horasEstado !== "APROBADAS") {
      Object.assign(aprobacion, { horasEstado: "PENDIENTE", horasEnviadasAt: now, horasRevisadasAt: null, horasRevisadaPorId: null, horasNota: null });
    }
  }
  const markDelivered = !cuentaComoHecho(record) || quedanPorEntregar;
  if (markDelivered) {
    const porEntregar = record.compactadoId ? await findGroupMembers(record.compactadoId) : [record];
    assertRetiroConfirmado(actor, porEntregar, record.id);
    await assertBollaEntrega(actor, porEntregar);
  }
  const updated = await updateRecordById(id, {
    ...(markDelivered ? { estado: "CONSEGNATO" } : {}),
    tiempoEspera: body.esperaMin / 60,
    ...aprobacion,
    ...(body.comentarios ? { comentarios: body.comentarios } : {}),
  });
  if (aprobacion.horasEstado === "PENDIENTE") void notifyReviewers(updated, `${actor.nombre} ${actor.apellido}`.trim(), body.esperaMin);
  if (markDelivered) {
    // Con que matricula se entrego (en un viaje compacto, todos sus servicios).
    const entregados = record.compactadoId ? (await findGroupMembers(record.compactadoId)).map((m) => m.id) : [id];
    for (const vehicleId of await registrarEntrega(actor, entregados)) await rematchAssignmentsForVehicle(vehicleId);
    await rematchAssignmentsForVehicle(record.vehicleId);
  }
  if (updated.compactadoId && updated.estado === "CONSEGNATO") await markGroupDelivered(updated.compactadoId);
  void (updated.compactadoId && updated.estado === "CONSEGNATO" ? sincronizzaAperti() : sincronizzaSicuro({ recordId: id }));
  // El pago usa los km del circuito: se asegura que este servicio lo tenga calculado.
  const circuito = await ensureCircuitSafe(updated.compactadoId ? ((await findGroupMembers(updated.compactadoId))[0]?.id ?? id) : id);
  const paid = circuito?.km && !updated.compactadoId ? { ...updated, circuitoKm: circuito.km, circuitoMin: circuito.idaMin + circuito.vueltaMin, circuitoKmBase: circuito.base?.km ?? circuito.km, circuitoMinBase: circuito.base?.min ?? null } : updated;
  return { estado: updated.estado, esperaMin: body.esperaMin, esperaEstado: updated.horasEstado ?? null, pago: computePayPreview(paid) };
};

// Aprobacion automatica: las horas que envia el chofer se aprueban solas si todo queda dentro de lo planificado, es
// decir, si el revisor no tendria nada que mirar. Se evalua en segundo plano cuando ya estan las paradas del GPS o,
// sin GPS, la estimacion por ruta. Quedan para una persona:
//  - los servicios anteriores a la fecha de corte de las funciones nuevas y los traspasos entre choferes,
//  - las horas que la oficina ya devolvio una vez, las de quien termino fuera del lugar de espera,
//  - cualquier caso con avisos (jornada o km fuera de lo razonable, GPS que no coincide, jornada larga sin pausa...),
//  - los que no traen km reales o no tienen circuito planificado: no hay con que comparar los km.
export const autoApproveIfOk = async (id) => {
  let record = await findRecordById(id);
  if (!record || record.horasEstado !== "PENDIENTE") return false;
  if (!viajesAplican(record.fechaServicio)) return false;
  if (record.servicioOrigenId || record.continuaciones?.length) return false;
  if (record.finFueraDeBase || record.horasDeclaradas?.reenvio) return false;
  if (!record.horaInicioReal || !record.horaFinReal) return false;

  // Con que comparar: el GPS del vehiculo o la estimacion por ruta, y el circuito para los km.
  if (!record.paradasCalculadasAt && !record.estimacionRuta) {
    await computeEstimacionForRecord(id).catch(() => {});
  }
  await ensureCircuitSafe(id);
  record = await findRecordById(id);
  if (!record || record.horasEstado !== "PENDIENTE") return false;
  if (!record.paradasCalculadasAt && !record.estimacionRuta) return false;
  await attachCompactados([record]);

  const viajeKm = record.compactado?.km;
  const kmReal = record.compactadoId ? viajeKm?.real : record.kilometrosReales;
  const kmPlan = record.compactadoId ? (viajeKm?.circuito ? viajeKm.planificado : null) : record.circuito?.km;
  if (!(kmReal > 0) || !(kmPlan > 0)) return false;

  const totalMin = (new Date(record.horaFinReal).getTime() - new Date(record.horaInicioReal).getTime()) / MIN_MS;
  if (buildWarnings(record, totalMin).length > 0) return false;

  const now = new Date();
  const updated = await updateRecordById(id, {
    horasEstado: "APROBADAS",
    horasRevisadasAt: now,
    horasRevisadaPorId: null,
    horasNota: null,
    horasDeclaradas: { ...(record.horasDeclaradas ?? {}), autoAprobada: true },
  });
  notify(updated, "Horas aprobadas", `${updated.codigo}: tus horas quedaron aprobadas`);
  return true;
};

// Aprobar (tal cual o ajustando la jornada) o devolver con una nota al chofer.
export const reviewHoursForActor = async (actor, id, body) => {
  await ensureKmhPago();
  if (!canManageFinance(actor)) throw new AppError("No tienes permisos para realizar esta accion", 403);
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  if (actor.cargo !== "RRHH") assertAccess(actor, record);

  if (!record.horasEstado) throw new AppError("El chofer todavia no cargo horas en este servicio", 409);
  // Un Responsable no aprueba sus propias horas (las revisa otra persona); el Admin si puede.
  if (record.driverId === actor.id && actor.cargo !== "OWNER") {
    throw new AppError("Tus propias horas las revisa otra persona de la oficina", 403);
  }

  const now = new Date();

  const soloEspera = esSoloEspera(record);
  if (body.accion === "DEVOLVER") {
    const updated = await updateRecordById(id, {
      horasEstado: "DEVUELTAS",
      horasNota: body.nota,
      horasRevisadasAt: now,
      horasRevisadaPorId: actor.id,
    });
    notify(updated, soloEspera ? "Espera devuelta" : "Horas devueltas", `${updated.codigo}: ${body.nota}`);
    return { jornada: toJornada(updated), pago: computePayPreview(updated) };
  }

  const wantsAdjust = ["inicio", "fin", "esperaMin", "pausaMin"].some((key) => body[key] !== undefined);
  const data = { horasEstado: "APROBADAS", horasRevisadasAt: now, horasRevisadaPorId: actor.id };

  // Espera sola (pago por km): se aprueba tal cual o con otros minutos (el ajuste cambia lo que cobra el chofer: tiene que saber por que).
  if (soloEspera) {
    if (body.esperaMin !== undefined && body.esperaMin !== Math.round((record.tiempoEspera ?? 0) * 60)) {
      if (!body.nota) throw new AppError("Explica el motivo del ajuste para que el chofer lo vea", 400);
      data.tiempoEspera = body.esperaMin / 60;
    }
    data.horasNota = body.nota || null;
    const updated = await updateRecordById(id, data);
    const ajustada = data.tiempoEspera !== undefined;
    notify(updated, ajustada ? "Espera aprobada con ajuste" : "Espera aprobada", ajustada ? `${updated.codigo}: ${body.nota}` : `${updated.codigo}: tu espera fue aprobada`);
    return { jornada: toJornada(updated), pago: computePayPreview(updated) };
  }

  if (wantsAdjust) {
    if (!record.horaInicioReal || !record.horaFinReal) {
      throw new AppError("Este servicio no tiene inicio y fin cargados para ajustar", 409);
    }
    const shift = computeShiftHours({
      inicio: body.inicio ?? record.horaInicioReal,
      fin: body.fin ?? record.horaFinReal,
      esperaMin: body.esperaMin ?? Math.round((record.tiempoEspera ?? 0) * 60),
      pausaMin: body.pausaMin ?? record.pausaMin ?? 0,
    });
    if (shift.error) throw new AppError(shift.error, 400);
    // Un ajuste cambia lo que cobra el chofer: tiene que saber por que.
    if (!body.nota) throw new AppError("Explica el motivo del ajuste para que el chofer lo vea", 400);
    Object.assign(data, {
      horaInicioReal: body.inicio ?? record.horaInicioReal,
      horaFinReal: body.fin ?? record.horaFinReal,
      pausaMin: shift.pausaMin,
      horasDia: shift.horasDia,
      horasNoche: shift.horasNoche,
      tiempoEspera: shift.tiempoEspera,
    });
  }
  data.horasNota = body.nota || null;

  const updated = await updateRecordById(id, data);
  if (wantsAdjust) {
    refreshParadasInBackground(id);
    refreshEstiloInBackground(id, { force: true });
  }
  notify(
    updated,
    wantsAdjust ? "Horas aprobadas con ajuste" : "Horas aprobadas",
    wantsAdjust ? `${updated.codigo}: ${body.nota}` : `${updated.codigo}: tus horas fueron aprobadas`
  );
  return { jornada: toJornada(updated), pago: computePayPreview(updated) };
};

const computePayPreview = (record) => {
  const actual = computeServicePay(record);
  return { actual: actual.total, siAprobada: computePayIfApproved(record).total, modo: actual.modo };
};

// Avisos para el revisor: cosas que merecen una segunda mirada antes de aprobar. No bloquean nada.
const buildWarnings = (record, totalMin) => {
  const warnings = [];
  const plannedStart = record.fechaRetiro ?? record.fechaServicio;
  // Un viaje compacto termina con la ETA de su ultimo servicio.
  const plannedEnd = record.compactado?.servicios?.length ? record.compactado.servicios.at(-1).eta : record.eta;
  if (plannedStart && plannedEnd) {
    const plannedMin = (new Date(plannedEnd).getTime() - new Date(plannedStart).getTime()) / MIN_MS;
    if (plannedMin > 0 && totalMin > plannedMin * 1.5 + 60) {
      warnings.push(`La jornada declarada (${hoursText(totalMin)}) supera bastante la planificada (${hoursText(plannedMin)})`);
    }
  }
  if (record.horaInicioReal && record.fechaRetiro) {
    const diffMin = (new Date(record.fechaRetiro).getTime() - new Date(record.horaInicioReal).getTime()) / MIN_MS;
    if (diffMin > 120) warnings.push(`El inicio declarado es ${hoursText(diffMin)} anterior a la fecha de retiro`);
    // Mucho despues de la salida planificada: por ejemplo un paquete retirado un dia que sale a entregar dias despues
    // (la "Fecha retiro" tiene que ser la hora en que sale a entregar, no la del retiro del paquete).
    if (-diffMin > 180) warnings.push(`El inicio declarado es ${hoursText(-diffMin)} posterior a la salida planificada (fecha de retiro)`);
  }
  const handover = record.servicioOrigenId ? record.traspasoHora : record.continuaciones?.[0]?.traspasoHora;
  if (record.servicioOrigenId) {
    const origin = record.servicioOrigen;
    if (handover && record.horaInicioReal && new Date(handover).getTime() - new Date(record.horaInicioReal).getTime() > 120 * MIN_MS) {
      warnings.push(`El inicio declarado es ${hoursText((new Date(handover) - new Date(record.horaInicioReal)) / MIN_MS)} anterior a la hora en que recibio el paquete`);
    }
    if (handover && origin?.horaFinReal && new Date(origin.horaFinReal) < new Date(handover)) {
      warnings.push(`${origin.driver ? `${origin.driver.nombre} ${origin.driver.apellido}` : "El chofer anterior"} declaro terminar su jornada antes de entregar el paquete`);
    }
  } else if (record.continuaciones?.[0] && !handover) {
    warnings.push("Traspaso sin hora de recepcion confirmada: el servicio sigue pendiente para el otro chofer");
  }
  // Lectura del GPS sobre el final de la jornada. El fin que se compara es el que declaro el chofer
  // (si la oficina lo ajusto, lo declarado queda en horasDeclaradas).
  const gps = record.gpsFin;
  const declaredEnd = new Date(record.horasDeclaradas?.fin ?? record.horaFinReal);
  const declaredStart = new Date(record.horasDeclaradas?.inicio ?? record.horaInicioReal);
  if (gps?.salidaAt && !Number.isNaN(declaredStart.getTime())) {
    const lateMin = (new Date(gps.salidaAt) - declaredStart) / MIN_MS;
    if (lateMin > 20) {
      warnings.push(`El vehiculo salio a las ${romeStamp(gps.salidaAt)}, ${hoursText(lateMin)} despues del inicio declarado (estaba parado fuera de los lugares de trabajo)`);
    }
  }
  if (gps && !Number.isNaN(declaredEnd.getTime())) {
    if (gps.ultimoMovimientoAt) {
      const movedAt = new Date(gps.ultimoMovimientoAt);
      const afterMin = (movedAt - declaredEnd) / MIN_MS;
      if (gps.continuaMoviendo) {
        warnings.push(`El vehiculo seguia circulando mas de ${hoursText(afterMin)} despues del fin declarado (${romeStamp(declaredEnd)})`);
      } else if (afterMin > 15) {
        warnings.push(`El vehiculo siguio circulando hasta las ${romeStamp(movedAt)}, ${hoursText(afterMin)} despues del fin declarado`);
      } else if (afterMin < -30) {
        warnings.push(`El vehiculo dejo de moverse a las ${romeStamp(movedAt)}, ${hoursText(-afterMin)} antes del fin declarado`);
      }
    }
    if (record.finFueraDeBase && gps.topeFinAt && declaredEnd.getTime() > new Date(gps.topeFinAt).getTime() + 15 * MIN_MS) {
      warnings.push(
        `Termino sin pasar por el lugar de espera: la regla paga hasta las ${romeStamp(gps.topeFinAt)} (lo que habria tardado en volver a ${gps.base}), declaro ${romeStamp(declaredEnd)}`
      );
    }
  }
  // Sin datos de GPS (ni del vehiculo ni del celular) lo unico que se puede contrastar es la estimacion por
  // ruta: retiro + paradas + retorno. Se compara lo declarado, sin la espera, con ese tiempo.
  const est = record.estimacionRuta;
  if (est && !record.paradasCalculadasAt && !Number.isNaN(declaredEnd.getTime()) && !Number.isNaN(declaredStart.getTime())) {
    const esperaMin = record.horasDeclaradas?.esperaMin ?? Math.round((record.tiempoEspera ?? 0) * 60);
    const declaredMin = (declaredEnd - declaredStart) / MIN_MS - esperaMin;
    const detail = `conduccion ${hoursText(est.conduccionIdaMin + est.conduccionVueltaMin)}, paradas ${hoursText(est.paradasMin)}, descansos ${hoursText(est.descansosMin)}`;
    if (declaredMin > est.totalMin * 1.25 + 45) {
      warnings.push(`Sin GPS: la jornada declarada (${hoursText(declaredMin)}, sin la espera) supera lo estimado por la ruta (${hoursText(est.totalMin)}: ${detail})`);
    } else if (declaredMin < est.totalMin * 0.75 && est.totalMin - declaredMin > 45) {
      warnings.push(`Sin GPS: la jornada declarada (${hoursText(declaredMin)}) es menor de lo que la ruta permite (${hoursText(est.totalMin)}); revisa el inicio y el fin`);
    }
    if (record.finFueraDeBase && declaredEnd.getTime() > new Date(est.finEstimadoAt).getTime() + 15 * MIN_MS) {
      warnings.push(`Sin GPS: termino sin pasar por el lugar de espera; la ruta estima el fin a las ${romeStamp(est.finEstimadoAt)} (volver a ${est.retorno.nombre}), declaro ${romeStamp(declaredEnd)}`);
    }
  }
  // Km declarados contra el circuito planificado (lugar de espera -> retiro -> paradas -> lugar de espera; en un viaje
  // compacto, el de todo el viaje).
  const viajeKm = record.compactado?.km;
  const enViaje = Boolean(record.compactadoId);
  const kmPlan = enViaje ? viajeKm?.planificado : record.circuito?.km;
  const kmReal = enViaje ? viajeKm?.real : record.kilometrosReales;
  if (kmPlan > 0 && kmReal > 0 && (!enViaje || viajeKm?.circuito)) {
    const circuito = `${kmPlan} km del circuito`;
    if (kmReal > kmPlan * 1.25 + 5) {
      warnings.push(`Km declarados (${kmReal}) superan lo planificado (${circuito}) por ${round1(kmReal - kmPlan)} km`);
    } else if (kmReal < kmPlan * 0.7 - 2) {
      warnings.push(`Km declarados (${kmReal}) son bastante menos que lo planificado (${circuito})`);
    }
  }
  if (totalMin > 12 * 60) warnings.push("Jornada de mas de 12 horas");
  if ((record.pausaMin ?? 0) >= 180) {
    warnings.push(`Pausa no trabajada de ${hoursText(record.pausaMin)} (descanso largo): revisa que corresponda y que las horas pagadas sean las trabajadas`);
  }
  if (record.pausaMin === 0 && totalMin > 6 * 60) warnings.push("Mas de 6 horas sin ninguna pausa declarada");
  return warnings;
};

// Cuantas horas pendientes se evaluan para aprobar solas cada vez que se abre la cola (el resto, la proxima vez).
const AUTO_APPROVE_PER_LOAD = 20;

// Cola de aprobacion: horas enviadas por los choferes (y, si se pide, las devueltas).
export const listHoursForReviewForActor = async (actor, { estado }) => {
  await ensureKmhPago();
  if (!canManageFinance(actor)) throw new AppError("No tienes permisos para realizar esta accion", 403);
  const estados = estado === "TODAS" ? ["PENDIENTE", "DEVUELTAS"] : [estado];
  let records = await findRecordsByHorasEstado({ estados, spedizzioneFilter: spedizzioneFilterForActor(actor) });

  // Lo que ya esta dentro de lo planificado no necesita que nadie lo revise: se aprueba solo (aunque se haya enviado
  // antes de que existiera la regla, o cuando recien ahora hay con que comparar). En la cola quedan las anomalias.
  const approved = new Set();
  const pendientes = records.filter((r) => r.horasEstado === "PENDIENTE").slice(0, AUTO_APPROVE_PER_LOAD);
  for (let i = 0; i < pendientes.length; i += 4) {
    await Promise.all(
      pendientes.slice(i, i + 4).map(async (r) => {
        if (await autoApproveIfOk(r.id).catch(() => false)) approved.add(r.id);
      })
    );
  }
  if (approved.size > 0) records = records.filter((r) => !approved.has(r.id));

  const paradasByRecord = await loadParadasForRecords(records.map((r) => r.id));
  // El circuito de cada servicio o viaje (para validar km y horas): se calcula la primera vez, de a pocos por vez.
  for (let i = 0; i < records.length; i += 4) {
    await Promise.all(
      records.slice(i, i + 4).map(async (r) => {
        if (!viajesAplican(r.fechaServicio)) return;
        const circuito = await ensureCircuitSafe(r.id);
        if (circuito) r.circuito = circuito;
      })
    );
  }
  await attachCompactados(records);

  // Al abrir la aprobacion se calculan, en segundo plano, las paradas de las jornadas que todavia no
  // las tienen (como mucho 3 por vez, la proxima vez que se abra ya estan).
  records
    .filter((r) => r.horaInicioReal && r.horaFinReal && !r.paradasCalculadasAt)
    .slice(0, 3)
    .forEach((r) => refreshParadasInBackground(r.id));

  return records.map((record) => {
    const totalMin =
      record.horaInicioReal && record.horaFinReal
        ? (new Date(record.horaFinReal).getTime() - new Date(record.horaInicioReal).getTime()) / MIN_MS
        : null;
    return {
      id: record.id,
      codigo: record.codigo,
      destinazione: record.destinazione,
      estadoServicio: record.estado,
      cliente: record.client?.nombre ?? null,
      chofer: record.driver ? `${record.driver.nombre} ${record.driver.apellido}` : null,
      driverId: record.driverId,
      targa: record.vehicle?.targa ?? null,
      fechaServicio: record.fechaServicio,
      fechaRetiro: record.fechaRetiro,
      eta: record.etaPendiente ? null : record.eta,
      kilometros: record.kilometros,
      kilometrosReales: record.kilometrosReales,
      rutaDistanciaKm: record.rutaDistanciaKm,
      // Viaje compacto: km de todo el viaje y como se repartieron (el principal es el que se aprueba).
      circuito: record.circuito ?? null,
      viaje: record.compactado
        ? { total: record.compactado.total, principal: record.compactado.principal, km: record.compactado.km, servicios: record.compactado.servicios }
        : null,
      comentarios: record.comentarios,
      jornada: toJornada(record),
      // Pago por km: lo unico que hay para revisar es la espera que declaro el chofer.
      soloEspera: esSoloEspera(record),
      totalMin,
      avisos: totalMin != null ? buildWarnings(record, totalMin) : [],
      pago: computePayPreview(record),
      traspaso: record.servicioOrigenId
        ? {
            tipo: "CONTINUACION",
            otroChofer: record.servicioOrigen?.driver
              ? `${record.servicioOrigen.driver.nombre} ${record.servicioOrigen.driver.apellido}`
              : null,
            hora: record.traspasoHora ?? null,
          }
        : record.continuaciones?.[0]
          ? {
              tipo: "ORIGEN",
              otroChofer: `${record.continuaciones[0].driver.nombre} ${record.continuaciones[0].driver.apellido}`,
              hora: record.continuaciones[0].traspasoHora ?? null,
            }
          : null,
      finFueraDeBase: record.finFueraDeBase,
      gpsFin: record.gpsFin ?? null,
      estimacionRuta: record.estimacionRuta ?? null,
      paradas: paradasByRecord.get(record.id) ?? [],
      paradasCalculadasAt: record.paradasCalculadasAt ?? null,
    };
  });
};

// Recalcula a mano las paradas de una jornada (por ejemplo si el GPS fallo al enviarla). Devuelve
// tambien la lectura del GPS sobre el fin y los avisos ya recalculados.
export const recalcParadasForActor = async (actor, id) => {
  if (!canManageFinance(actor)) throw new AppError("No tienes permisos para realizar esta accion", 403);
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  if (actor.cargo !== "RRHH") assertAccess(actor, record);
  // Si no hay datos de GPS (vehiculo ni celular) se deja la estimacion por ruta en su lugar.
  let gpsError = null;
  try {
    await computeParadasForRecord(id);
  } catch (err) {
    gpsError = err.message;
    try {
      await computeEstimacionForRecord(id);
    } catch {
      throw err;
    }
  }
  const [byRecord, fresh] = [await loadParadasForRecords([id]), await findRecordById(id)];
  const totalMin =
    fresh.horaInicioReal && fresh.horaFinReal
      ? (new Date(fresh.horaFinReal).getTime() - new Date(fresh.horaInicioReal).getTime()) / MIN_MS
      : null;
  return {
    paradas: byRecord.get(id) ?? [],
    paradasCalculadasAt: fresh.paradasCalculadasAt,
    gpsFin: fresh.gpsFin ?? null,
    estimacionRuta: fresh.estimacionRuta ?? null,
    gpsError,
    avisos: totalMin != null ? buildWarnings(fresh, totalMin) : [],
  };
};

// Recalcula a mano la estimacion por ruta de un servicio (retiro + paradas + retorno), sin GPS.
export const recalcEstimacionForActor = async (actor, id) => {
  if (!canManageFinance(actor)) throw new AppError("No tienes permisos para realizar esta accion", 403);
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  if (actor.cargo !== "RRHH") assertAccess(actor, record);
  const estimacionRuta = await computeEstimacionForRecord(id);
  const fresh = await findRecordById(id);
  const totalMin =
    fresh.horaInicioReal && fresh.horaFinReal
      ? (new Date(fresh.horaFinReal).getTime() - new Date(fresh.horaInicioReal).getTime()) / MIN_MS
      : null;
  return { estimacionRuta, avisos: totalMin != null ? buildWarnings(fresh, totalMin) : [] };
};

// El chofer que recibio un servicio de otro indica a que hora le dieron el paquete. Hasta entonces el
// servicio queda pendiente y no puede cargar sus horas. La oficina tambien puede completarla.
export const setReceptionTimeForActor = async (actor, id, body) => {
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  assertAccess(actor, record);
  assertChoferConfirmado(actor, record);
  if (!record.servicioOrigenId) throw new AppError("Este servicio no fue recibido de otro chofer", 409);
  if (record.horasEstado === "APROBADAS" && !isPrivileged(actor)) {
    throw new AppError("Las horas de este servicio ya fueron aprobadas: avisa al responsable", 409);
  }

  const hora = body.hora;
  if (hora.getTime() > Date.now() + 5 * MIN_MS) {
    throw new AppError("La hora en que recibiste el paquete no puede ser futura", 400);
  }
  const origin = record.servicioOrigen;
  const originStart = new Date(origin.horaInicioReal ?? origin.fechaRetiro ?? origin.fechaServicio).getTime();
  if (hora.getTime() < originStart - 2 * 60 * MIN_MS) {
    throw new AppError("La hora no puede ser anterior al inicio del servicio original", 400);
  }
  if (record.horaInicioReal && record.horaInicioReal.getTime() > hora.getTime()) {
    throw new AppError(
      `Tu jornada ya cargada empieza a las ${romeStamp(record.horaInicioReal)}, despues de esta hora: corrige primero tus horas`,
      409
    );
  }

  const updated = await updateRecordById(id, {
    traspasoHora: hora,
    ...(record.estado === "IN_SOSPESO" ? { estado: "IN_CONSEGNA" } : {}),
  });
  return { traspasoHora: updated.traspasoHora, estado: updated.estado };
};
