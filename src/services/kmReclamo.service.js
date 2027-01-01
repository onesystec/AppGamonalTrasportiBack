import { prisma } from "../config/prisma.js";
import { findRecordById } from "../models/record.model.js";
import { AppError } from "../utils/AppError.js";
import { recordAreaKey } from "../utils/areaAccess.js";
import { kmFacturables, kmMultiplier } from "../utils/kmFacturables.js";
import { ESTADOS_CORTADOS, PLAZO_DECLARAR_HORAS } from "../utils/kmReclamo.js";
import { computeShiftHours } from "../utils/workHours.js";
import { assertAccess, spedizzioneFilterForActor } from "./record.service.js";
import { circuitPoints, recalcularViajes } from "./rutaEstimada.service.js";
import { geocodeAddress } from "./geocoding.service.js";
import { routeWithTimeline } from "./routing.service.js";
import { kmGpsEntre } from "./reprogramacion.service.js";
import { idsDeLaOficina } from "./oficinaAvisos.service.js";
import { sendPushToUserIds } from "./pushNotification.service.js";
import { rematchAssignmentsForVehicle } from "./assignmentRematch.service.js";
import { sincronizzaSicuro } from "./collegamentoInvio.service.js";

// Km reclamados por servicios anulados o reprogramados: el chofer los declara, y un Admin o Responsable los aprueba, los corrige o
// los rechaza. Recien al aprobarlos el servicio cuenta como trabajado (pago y horas). Ver utils/kmReclamo.js.

const MAX_KM = 5000;
const round1 = (value) => Math.round(value * 10) / 10;
const round2 = (value) => Math.round(value * 100) / 100;
const texto = (value, max) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);
const nombreDe = (user) => (user ? `${user.nombre} ${user.apellido}`.trim() : null);

const assertOficina = (actor) => {
  if (actor.cargo !== "OWNER" && actor.cargo !== "ADMIN") throw new AppError("Solo Admin y Responsables pueden revisar los km reclamados", 403);
};

// Best-effort: un fallo de push nunca debe romper la declaracion o la revision.
const notify = (ids, title, body, data) => void sendPushToUserIds(ids, { title, body, data }).catch(() => {});

const cargar = async (id) => {
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  return record;
};

const validarJornada = ({ salida, fin, esperaHoras }) => {
  const shift = computeShiftHours({ inicio: salida, fin, esperaMin: Math.round((esperaHoras ?? 0) * 60) });
  if (shift.error) throw new AppError(shift.error, 400);
  if (new Date(fin).getTime() > Date.now() + 60 * 60 * 1000) throw new AppError("La hora de fin no puede estar en el futuro", 400);
  return shift;
};

// Km por carretera hasta donde dice que llego y de vuelta (base -> retiro si ya habia retirado -> punto -> base). null si no se puede.
const kmMapa = async (record, declarado) => {
  const destino =
    declarado.lat != null && declarado.lng != null
      ? { lat: declarado.lat, lng: declarado.lng }
      : declarado.hasta
        ? await geocodeAddress(declarado.hasta)
        : null;
  if (!destino) return null;
  const circuito = await circuitPoints([record]);
  if (!circuito?.base) return null;
  const puntos = [circuito.base, ...(record.retiroConfirmadoAt ? circuito.retiros.slice(0, 1) : []), destino, circuito.base];
  let total = 0;
  for (let i = 0; i < puntos.length - 1; i += 1) {
    const ruta = await routeWithTimeline(puntos[i], puntos[i + 1]);
    if (!ruta) return null;
    total += ruta.cumKm.at(-1) ?? 0;
  }
  return total > 0 ? round1(total) : null;
};

// GPS y mapa para comparar con lo declarado. Tarda (consultas externas): se calcula despues de responder.
const compararEnFondo = async (recordId, declarado) => {
  try {
    const record = await cargar(recordId);
    const [gps, mapa] = await Promise.all([
      kmGpsEntre(record, new Date(declarado.salida).getTime(), new Date(declarado.fin).getTime()).catch(() => ({ km: null, fuente: null })),
      kmMapa(record, declarado).catch(() => null),
    ]);
    const actual = await prisma.record.findUnique({ where: { id: recordId }, select: { kmReclamo: true } });
    if (actual?.kmReclamo?.declarado?.at !== declarado.at) return;
    await prisma.record.update({
      where: { id: recordId },
      data: { kmReclamo: { ...actual.kmReclamo, comparacion: { gpsKm: gps.km, gpsFuente: gps.fuente, mapaKm: mapa } } },
      select: { id: true },
    });
  } catch (err) {
    console.error("[kmReclamo] no se pudo comparar con GPS/mapa:", err.message);
  }
};

// Guarda lo que declaro el chofer y lo deja por aprobar. La usan el formulario del chofer y la aprobacion de un pedido de
// anulacion / reprogramacion.
export const registrarDeclaracion = async (recordId, datos, { tipo, origen, porId, kmPlanificados = null, now = new Date() }) => {
  const record = await cargar(recordId);
  const previo = record.kmReclamo ?? null;
  const km = round1(Number(datos.km) || 0);
  const esperaHoras = round2(Number(datos.esperaHoras) || 0);
  const salida = datos.salida ? new Date(datos.salida).toISOString() : null;
  const fin = datos.fin ? new Date(datos.fin).toISOString() : null;
  const declarado = {
    km,
    esperaHoras,
    salida,
    fin,
    hasta: texto(datos.hasta, 200),
    lat: datos.lat ?? null,
    lng: datos.lng ?? null,
    nota: texto(datos.nota, 300),
    porId,
    at: now.toISOString(),
  };
  await prisma.record.update({
    where: { id: recordId },
    data: {
      kmReclamoEstado: "POR_APROBAR",
      kmReclamo: {
        tipo: previo?.tipo ?? tipo,
        origen: previo?.origen ?? origen,
        creadoAt: previo?.creadoAt ?? now.toISOString(),
        plazoAt: previo?.plazoAt ?? new Date(now.getTime() + PLAZO_DECLARAR_HORAS * 60 * 60 * 1000).toISOString(),
        kmPlanificados: kmPlanificados ?? previo?.kmPlanificados ?? kmFacturables(record),
        declarado,
        comparacion: null,
        resolucion: null,
      },
    },
    select: { id: true },
  });
  if (salida && fin) void compararEnFondo(recordId, declarado);
  const ids = (await idsDeLaOficina(recordAreaKey(record))).filter((id) => id !== record.driverId);
  notify(ids, "Km por aprobar", `${nombreDe(record.driver) ?? "Un chofer"} declaró ${km} km en ${record.codigo}`, { type: "km-revision", recordId });
};

export const declararKmForActor = async (actor, id, body) => {
  const record = await cargar(id);
  if (record.driverId !== actor.id) throw new AppError("El servicio no está asignado a ti", 403);
  if (record.kmReclamoEstado !== "POR_DECLARAR") throw new AppError("Este servicio no tiene km pendientes de declarar", 409);
  if (new Date(record.kmReclamo?.plazoAt).getTime() < Date.now()) {
    throw new AppError(`Pasaron las ${PLAZO_DECLARAR_HORAS} horas para declarar: pídelo a la oficina`, 409);
  }
  validarJornada(body);
  await registrarDeclaracion(id, body, { tipo: record.kmReclamo.tipo, origen: record.kmReclamo.origen, porId: actor.id });
  return { estado: "POR_APROBAR" };
};

const SELECT_LISTA = {
  id: true,
  codigo: true,
  shipment: true,
  destinazione: true,
  estado: true,
  fechaServicio: true,
  driverId: true,
  driver: { select: { nombre: true, apellido: true } },
  circuitoKm: true,
  kmReclamoEstado: true,
  kmReclamo: true,
};

const toItem = (r, actorId) => {
  const c = r.kmReclamo ?? {};
  return {
    id: r.id,
    codigo: r.codigo,
    shipment: r.shipment,
    destinazione: r.destinazione,
    fechaServicio: r.fechaServicio,
    chofer: nombreDe(r.driver),
    propio: r.driverId === actorId,
    estado: r.kmReclamoEstado,
    tipo: c.tipo ?? (r.estado === "RISCHEDULATO" ? "REPROGRAMADO" : "ANULADO"),
    origen: c.origen ?? null,
    creadoAt: c.creadoAt ?? null,
    plazoAt: c.plazoAt ?? null,
    vencido: r.kmReclamoEstado === "POR_DECLARAR" && new Date(c.plazoAt).getTime() < Date.now(),
    declarado: c.declarado ?? null,
    // El servicio completo: el circuito planificado o, sin el, los km planificados.
    kmServicio: r.circuitoKm ?? c.kmPlanificados ?? null,
    gpsKm: c.comparacion?.gpsKm ?? null,
    gpsFuente: c.comparacion?.gpsFuente ?? null,
    mapaKm: c.comparacion?.mapaKm ?? null,
    resolucion: c.resolucion ?? null,
  };
};

// Cola de la oficina: los pendientes (por aprobar y sin declarar) o los ya resueltos.
export const listReclamosForActor = async (actor, { estado = "PENDIENTES" } = {}) => {
  assertOficina(actor);
  const estados = estado === "RESUELTOS" ? ["APROBADO", "RECHAZADO"] : ["POR_APROBAR", "POR_DECLARAR"];
  const scope = spedizzioneFilterForActor(actor);
  const records = await prisma.record.findMany({
    where: { AND: [{ kmReclamoEstado: { in: estados } }, { estado: { in: ESTADOS_CORTADOS } }, scope ?? {}] },
    select: SELECT_LISTA,
    orderBy: estado === "RESUELTOS" ? { updatedAt: "desc" } : { fechaServicio: "asc" },
    take: estado === "RESUELTOS" ? 100 : 300,
  });
  return records.map((r) => toItem(r, actor.id));
};

// Los del propio chofer: lo que todavia puede declarar y lo que esta en revision.
export const misReclamosForActor = async (actor) => {
  const records = await prisma.record.findMany({
    where: { driverId: actor.id, kmReclamoEstado: { in: ["POR_DECLARAR", "POR_APROBAR"] }, estado: { in: ESTADOS_CORTADOS } },
    select: SELECT_LISTA,
    orderBy: { fechaServicio: "desc" },
    take: 50,
  });
  return records.map((r) => toItem(r, actor.id)).filter((item) => !item.vencido);
};

const cargarParaRevisar = async (actor, id) => {
  assertOficina(actor);
  const record = await cargar(id);
  assertAccess(actor, record);
  if (!record.kmReclamoEstado || !ESTADOS_CORTADOS.includes(record.estado)) throw new AppError("Este servicio no tiene km reclamados", 409);
  if (record.kmReclamoEstado === "APROBADO") throw new AppError("Estos km ya fueron aprobados", 409);
  // Igual que con las horas: un Responsable no revisa sus propios km; el Admin si puede.
  if (record.driverId === actor.id && actor.cargo !== "OWNER") throw new AppError("Tus propios km los revisa otra persona de la oficina", 403);
  return record;
};

// Aprobar tal cual o corrigiendo (con motivo). Los km pasan a ser los del servicio (se facturan y se pagan) y, con salida y fin,
// queda tambien la jornada y la espera aprobadas: una sola revision para todo.
export const aprobarReclamoForActor = async (actor, id, body) => {
  const record = await cargarParaRevisar(actor, id);
  const claim = record.kmReclamo ?? {};
  const d = claim.declarado ?? null;

  const km = body.km ?? d?.km;
  if (km == null) throw new AppError("Indica los km a aprobar", 400, { km: ["Obligatorio"] });
  if (km < 0 || km > MAX_KM) throw new AppError(`Los km tienen que estar entre 0 y ${MAX_KM}`, 400);
  const esperaHoras = round2(body.esperaHoras ?? d?.esperaHoras ?? 0);
  if (!(km > 0) && !(esperaHoras > 0)) throw new AppError("Sin km ni espera no hay nada que aprobar: usa Rechazar", 400);
  const salida = body.salida ?? d?.salida ?? null;
  const fin = body.fin ?? d?.fin ?? null;

  const cambiado = d && (round1(km) !== d.km || esperaHoras !== (d.esperaHoras ?? 0));
  const cambioHora = d && ((body.salida && new Date(body.salida).toISOString() !== d.salida) || (body.fin && new Date(body.fin).toISOString() !== d.fin));
  const motivo = texto(body.motivo, 300);
  if ((cambiado || cambioHora) && !motivo) throw new AppError("Explica el motivo del ajuste para que el chofer lo vea", 400);

  const now = new Date();
  const jornada = {};
  if (salida && fin) {
    const shift = validarJornada({ salida, fin, esperaHoras });
    Object.assign(jornada, {
      horaInicioReal: new Date(salida),
      horaFinReal: new Date(fin),
      pausaMin: shift.pausaMin,
      horasDia: shift.horasDia,
      horasNoche: shift.horasNoche,
      tiempoEspera: shift.tiempoEspera,
    });
  } else if (esperaHoras > 0) {
    jornada.tiempoEspera = esperaHoras;
  }
  if (Object.keys(jornada).length > 0) Object.assign(jornada, { horasEstado: "APROBADAS", horasRevisadasAt: now, horasRevisadaPorId: actor.id, horasNota: motivo });

  const kmFinal = round1(km);
  // En DHL y AB Service el campo guarda solo la ida (se cuenta x2 al facturar).
  const kilometros = round2(kmFinal / kmMultiplier(record));
  const corte =
    record.estado === "ANNULLATO"
      ? {
          anuladoAt: record.anuladoAt ?? now,
          kilometros,
          anulacion: {
            kmPlanificados: claim.kmPlanificados ?? null,
            kmHechos: kmFinal,
            kmIngresados: kmFinal,
            soloIda: false,
            kilometrosOriginales: record.kilometros ?? null,
            nota: motivo,
            porId: actor.id,
            at: now.toISOString(),
          },
        }
      : {
          reprogramadoAt: record.reprogramadoAt ?? now,
          kilometros,
          reprogramacion: { ...(record.reprogramacion ?? {}), kmPlanificados: claim.kmPlanificados ?? null, kmHechos: kmFinal },
        };

  const declarados = d && d.km !== kmFinal ? ` (declarados ${d.km})` : "";
  await prisma.record.update({
    where: { id },
    data: {
      ...corte,
      ...jornada,
      kmReclamoEstado: "APROBADO",
      kmReclamo: { ...claim, resolucion: { decision: "APROBADO", km: kmFinal, esperaHoras, motivo, porId: actor.id, at: now.toISOString() } },
      comentarios: [record.comentarios, `Km aprobados: ${kmFinal} km${declarados}.${motivo ? ` ${motivo}` : ""}`].filter(Boolean).join("\n"),
    },
    select: { id: true },
  });
  void sincronizzaSicuro({ recordId: id });
  void recalcularViajes([id]);
  void rematchAssignmentsForVehicle(record.vehicleId);
  notify([record.driverId], cambiado ? "Km aprobados con ajuste" : "Km aprobados", `${record.codigo}: ${kmFinal} km${motivo ? `. ${motivo}` : ""}`, { type: "km-resuelto", recordId: id });
  return { estado: "APROBADO" };
};

export const rechazarReclamoForActor = async (actor, id, { motivo }) => {
  const record = await cargarParaRevisar(actor, id);
  if (record.kmReclamoEstado === "RECHAZADO") throw new AppError("Estos km ya fueron rechazados", 409);
  const nota = texto(motivo, 300);
  if (!nota) throw new AppError("Explica el motivo para que el chofer lo vea", 400);
  await prisma.record.update({
    where: { id },
    data: {
      kmReclamoEstado: "RECHAZADO",
      kmReclamo: { ...(record.kmReclamo ?? {}), resolucion: { decision: "RECHAZADO", km: 0, motivo: nota, porId: actor.id, at: new Date().toISOString() } },
    },
    select: { id: true },
  });
  notify([record.driverId], "Km rechazados", `${record.codigo}: ${nota}`, { type: "km-resuelto", recordId: id });
  return { estado: "RECHAZADO" };
};
