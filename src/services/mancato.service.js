import { canManageFinance } from "../utils/financeAccess.js";
import { randomUUID } from "node:crypto";
import {
  countActiveChoferes,
  countMancatos,
  createMancato as createMancatoRecord,
  deleteMancatoById,
  findMancatoById,
  findMancatoByNumero,
  findMancatos,
  findMancatosForStats,
  findMancatosOfMonth,
  updateMancatoAssignment,
  findRecordForAssignment,
  findRecordIdsInArea,
  findVehicleByTarga,
  sumMancatosCosto,
  updateMancatoById,
} from "../models/mancato.model.js";
import {
  ASIGNACION_DESDE,
  ASIGNACION_DESDE_DAY,
  listCandidatesForMancato,
  matchMancato,
  rematchAll,
  tramoForService,
} from "./mancatoMatching.service.js";
import { deleteObject, getSignedUrlForKey, uploadObject } from "./storage.service.js";
import { romeHHMM, romeLocalToDate, romeDay } from "../utils/romeTime.js";
import { compressImage } from "../utils/imageProcessor.js";
import { canAccessRecordArea, mancatoAreaWhere, recordAreaWhere } from "../utils/areaAccess.js";
import { AppError } from "../utils/AppError.js";
import { resolveServicioParaSubir } from "./servicioPropio.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;
// Regla de la empresa: el vencimiento es la fecha del aviso (la del transito, no la de
// subida) + 13 dias. Los avisos dan hasta el dia 15 posterior; la empresa paga con dos dias
// de margen. Se paga hasta el final de ese ultimo dia.
const PLAZO_DIAS_DESPUES_DE_LA_FECHA = 13;
// Un mancato que no concuerda con ningun servicio espera este tiempo (desde que se subio) a que
// la oficina cargue el servicio; pasado el plazo se muestra como "fuera del horario laboral".
// No se guarda: se deriva al leer (igual que Pendiente/Vencido), asi no hace falta ningun cron
// y, si el servicio aparece despues, el mancato igual puede asignarse.
const ESPERA_SERVICIO_DIAS = 7;
// El chofer tiene que subir el aviso dentro de este tiempo desde el transito; si tarda mas, la oficina lo ve marcado.
const SUBIDA_LIMITE_HORAS = 48;


const dayToDate = (day) => new Date(`${day}T00:00:00.000Z`);
const dayDiff = (fromDay, toDay) => Math.round((dayToDate(toDay) - dayToDate(fromDay)) / DAY_MS);
const addDays = (day, days) => new Date(dayToDate(day).getTime() + days * DAY_MS);
const dateOnlyToDay = (date) => date.toISOString().slice(0, 10);

const waitCutoff = () => new Date(Date.now() - ESPERA_SERVICIO_DIAS * DAY_MS);

// Estado de asignacion que se muestra (ver ESPERA_SERVICIO_DIAS). Los de antes del 1 de julio de 2026 que no tienen
// servicio son "historicos": no se asignan, no esperan servicio y no generan alertas.
const isHistorico = (m) => m.asignacion === "EN_ESPERA" && !m.recordId && dateOnlyToDay(m.fecha) < ASIGNACION_DESDE_DAY;

const displayAsignacion = (m) => {
  if (isHistorico(m)) return "HISTORICO";
  if (m.asignacion === "MANUAL" && !m.recordId) return "FUERA_DE_HORARIO";
  if (m.asignacion === "EN_ESPERA" && m.createdAt <= waitCutoff()) return "FUERA_DE_HORARIO";
  return m.asignacion;
};

const displayMotivo = (m, shown) => {
  if (shown === "HISTORICO") return "Anterior al 1 de julio de 2026: no se asigna a un servicio.";
  if (shown === "FUERA_DE_HORARIO") {
    return m.asignacion === "MANUAL"
      ? "La oficina lo dejo sin servicio: fuera del horario laboral."
      : `No apareció ningun servicio en ${ESPERA_SERVICIO_DIAS} dias: fuera del horario laboral. Si se carga uno, se asigna solo.`;
  }
  if (shown === "EN_ESPERA") {
    return "Esperando que se cargue el servicio. Se vuelve a evaluar solo cuando se cargue o edite un servicio de este vehiculo.";
  }
  return m.asignacionMotivo;
};

const asignacionWhere = (value) => {
  const cutoff = waitCutoff();
  switch (value) {
    case "EN_ESPERA":
      return { asignacion: "EN_ESPERA", createdAt: { gt: cutoff }, fecha: { gte: ASIGNACION_DESDE } };
    case "HISTORICO":
      return { asignacion: "EN_ESPERA", recordId: null, fecha: { lt: ASIGNACION_DESDE } };
    case "FUERA_DE_HORARIO":
      return {
        OR: [
          { asignacion: "MANUAL", recordId: null },
          { asignacion: "EN_ESPERA", createdAt: { lte: cutoff }, fecha: { gte: ASIGNACION_DESDE } },
        ],
      };
    case "MANUAL":
      return { asignacion: "MANUAL", recordId: { not: null } };
    case "REVISAR":
      return {
        OR: [
          { asignacion: "SUGERIDO" },
          { asignacion: "EN_ESPERA", createdAt: { gt: cutoff }, fecha: { gte: ASIGNACION_DESDE } },
        ],
      };
    default:
      return { asignacion: value };
  }
};

const calcVencimiento = (fechaDay) => addDays(fechaDay, PLAZO_DIAS_DESPUES_DE_LA_FECHA);

// Historial vencidos: sin pagar, ya vencidos y con fecha de aviso de antes de los 2 meses anteriores al actual
// (en octubre quedan a la vista agosto, septiembre y octubre). Pasan solos al cambiar de mes.
const HISTORIAL_MESES = 2;
const historialCutoff = (today) => {
  const [y, m] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 - HISTORIAL_MESES, 1)).toISOString().slice(0, 10);
};

// Pendiente / Vencido / Historial / Pagado nunca se guardan: se derivan de pagado + fechaVencimiento.
// Observado = la oficina lo marco porque no se puede pagar por algun motivo (si se paga, pasa a Pagado).
const deriveEstado = (m, today) => {
  if (m.pagado) return "PAGADO";
  if (m.observado) return "OBSERVADO";
  if (dateOnlyToDay(m.fechaVencimiento) >= today) return "PENDIENTE";
  return dateOnlyToDay(m.fecha) < historialCutoff(today) ? "HISTORIAL_VENCIDO" : "VENCIDO";
};

const estadoWhere = (estado, today) => {
  const todayDate = dayToDate(today);
  const cutoffDate = dayToDate(historialCutoff(today));
  if (estado === "PAGADO") return { pagado: true };
  if (estado === "OBSERVADO") return { pagado: false, observado: true };
  if (estado === "HISTORIAL_VENCIDO") {
    return { pagado: false, observado: false, fechaVencimiento: { lt: todayDate }, fecha: { lt: cutoffDate } };
  }
  if (estado === "VENCIDO") {
    return { pagado: false, observado: false, fechaVencimiento: { lt: todayDate }, fecha: { gte: cutoffDate } };
  }
  if (estado === "PENDIENTE") return { pagado: false, observado: false, fechaVencimiento: { gte: todayDate } };
  return {};
};

// Atajo "Vencen hoy / mañana": sin pagar, no observados y con vencimiento ese dia (o los dos).
const venceWhere = (vence, today) => {
  const rangos = {
    HOY: { gte: dayToDate(today), lte: dayToDate(today) },
    MANANA: { gte: addDays(today, 1), lte: addDays(today, 1) },
    HOY_MANANA: { gte: dayToDate(today), lte: addDays(today, 1) },
  };
  if (!rangos[vence]) return null;
  return { pagado: false, observado: false, fechaVencimiento: rangos[vence] };
};

// El chofer solo ve los suyos; OWNER/ADMIN ven todos y pueden filtrar por chofer.
const buildWhere = (actor, filters, today) => {
  const and = [];
  if (!canManageFinance(actor)) and.push({ driverId: actor.id });
  else if (filters.driverId) and.push({ driverId: filters.driverId });
  // Un Responsable ve los mancatos de servicios de sus areas y los que cargo el; sin servicio asignado
  // (aun en espera) solo los ven los Admin.
  const areaWhere = mancatoAreaWhere(actor);
  if (areaWhere) and.push({ OR: [areaWhere, { createdById: actor.id }] });

  if (filters.estado) and.push(estadoWhere(filters.estado, today));
  const vence = venceWhere(filters.vence, today);
  if (vence) and.push(vence);
  if (filters.targa) {
    and.push({ targa: { contains: filters.targa.replace(/\s+/g, "").toUpperCase() } });
  }
  if (filters.from) and.push({ fecha: { gte: dayToDate(filters.from) } });
  if (filters.to) and.push({ fecha: { lte: dayToDate(filters.to) } });
  if (filters.fueraDePlazo === "true") and.push({ fueraDePlazo: true });
  if (filters.asignacion) and.push(asignacionWhere(filters.asignacion));
  if (filters.q) {
    const q = filters.q;
    const or = [
      { numero: { contains: q, mode: "insensitive" } },
      { targa: { contains: q.replace(/\s+/g, ""), mode: "insensitive" } },
      { comentarios: { contains: q, mode: "insensitive" } },
      { driver: { is: { nombre: { contains: q, mode: "insensitive" } } } },
      { driver: { is: { apellido: { contains: q, mode: "insensitive" } } } },
    ];
    // Un importe ("37", "37,5", "37.50"): con decimales es ese importe; sin decimales, todo lo de ese euro (37 trae de 37,00 a 37,99).
    const importe = q.replace(/\s|€/g, "").replace(",", ".");
    if (/^\d+(\.\d{1,2})?$/.test(importe)) {
      const n = Number(importe);
      or.push(importe.includes(".") ? { costo: n } : { costo: { gte: n, lt: n + 1 } });
    }
    and.push({ OR: or });
  }
  return and.length > 0 ? { AND: and } : {};
};

const assertAccess = (actor, mancato) => {
  if (mancato.driverId === actor.id || actor.cargo === "OWNER") return;
  if (canManageFinance(actor)) {
    // Los que no tienen servicio los ven todos los Admin y Responsables.
    const inArea = !mancato.recordId || (mancato.record && canAccessRecordArea(actor, mancato.record));
    if (inArea || mancato.createdById === actor.id) return;
  }
  throw new AppError("No tienes permisos para realizar esta accion", 403);
};

// PDFs tal cual; imagenes comprimidas y normalizadas a webp (mismo criterio que
// document.service.js y recordFile.service.js).
const processFile = async (file) => {
  if (file.mimetype === "application/pdf") {
    return { buffer: file.buffer, mimeType: "application/pdf", ext: "pdf" };
  }
  const buffer = await compressImage(file.buffer);
  return { buffer, mimeType: "image/webp", ext: "webp" };
};

const buildKey = (id, kind, ext) => `mancato/${id}/${kind}-${Date.now()}-${randomUUID()}.${ext}`;

const uploadAttachment = async (id, kind, file) => {
  const { buffer, mimeType, ext } = await processFile(file);
  const key = buildKey(id, kind, ext);
  await uploadObject(key, buffer, mimeType);
  return key;
};

const person = (p) => (p ? { id: p.id, nombre: p.nombre, apellido: p.apellido } : null);

const attachment = async (key) =>
  key ? { url: await getSignedUrlForKey(key), esPdf: key.endsWith(".pdf") } : null;

// El bucket es privado: la respuesta lleva URLs firmadas frescas, nunca la key interna.
const toResponse = async (m, today) => {
  const vencimientoDay = dateOnlyToDay(m.fechaVencimiento);
  const asignacionShown = displayAsignacion(m);
  const [foto, comprobante] = await Promise.all([attachment(m.fotoKey), attachment(m.comprobanteKey)]);
  const diasRestantes = dayDiff(today, vencimientoDay);
  // Horas entre el transito (o el inicio del dia del aviso si no tiene hora) y la subida al sistema.
  const transitoRef = m.fechaHoraTransito ?? romeLocalToDate(dateOnlyToDay(m.fecha), "00:00");
  const horasHastaSubida = Math.max(0, Math.floor((m.createdAt - transitoRef) / (60 * 60 * 1000)));
  return {
    id: m.id,
    numero: m.numero,
    targa: m.targa,
    vehicleId: m.vehicleId,
    driver: person(m.driver),
    registradoPor: person(m.createdBy),
    fecha: m.fecha,
    fechaHoraTransito: m.fechaHoraTransito,
    horaTransito: m.fechaHoraTransito ? romeHHMM(m.fechaHoraTransito) : null,
    fechaVencimiento: m.fechaVencimiento,
    costo: Number(m.costo),
    sitioWeb: m.sitioWeb,
    entrada: m.entrada,
    salida: m.salida,
    foto,
    comprobante,
    comentarios: m.comentarios,
    estado: deriveEstado(m, today),
    pagado: m.pagado,
    observado: m.observado,
    pagadoAt: m.pagadoAt,
    // Negativo = vencido hace N dias; 0 = vence hoy.
    diasRestantes,
    // Se subio al sistema cuando el plazo ya habia vencido (queda fijo al crear).
    fueraDePlazo: m.fueraDePlazo,
    diasTarde: m.fueraDePlazo ? Math.max(0, dayDiff(vencimientoDay, romeDay(m.createdAt))) : 0,
    pagadoFueraDePlazo: Boolean(m.pagadoAt) && romeDay(m.pagadoAt) > vencimientoDay,
    horasHastaSubida,
    subidoTarde: horasHastaSubida > SUBIDA_LIMITE_HORAS,
    // Servicio al que pertenece este peaje (ver mancatoMatching.service.js).
    asignacion: asignacionShown,
    tramo: m.tramo,
    asignacionMotivo: displayMotivo(m, asignacionShown),
    esperaHasta:
      asignacionShown === "EN_ESPERA"
        ? new Date(m.createdAt.getTime() + ESPERA_SERVICIO_DIAS * DAY_MS)
        : null,
    servicio: m.record
      ? {
          id: m.record.id,
          codigo: m.record.codigo,
          estado: m.record.estado,
          cliente: m.record.client?.nombre ?? null,
          destinazione: m.record.destinazione,
          driver: person(m.record.driver),
          fechaRetiro: m.record.fechaRetiro,
          eta: m.record.eta,
          targa: m.record.vehicle?.targa ?? null,
          targaFinal: m.record.vehiculoFinal?.targa ?? null,
          // La targa del peaje no es la de este servicio (un dato viejo o un cambio de vehiculo): la oficina lo ve marcado y lo corrige.
          targaNoCoincide: Boolean(m.vehicleId) && ![m.record.vehicleId, m.record.vehiculoFinalId].includes(m.vehicleId),
        }
      : null,
    // Fecha y hora reales de registro: la pone el sistema, no se puede editar.
    registradoAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
};

// Lo que ve el chofer: solo la informacion que el sube, cuando la subio y si la subio tarde (mas de 48 h). El estado, los plazos, el
// pago y el comprobante los maneja la oficina y no se le envian. "editable" le dice si todavia puede
// corregirlo (sin revelar si esta pagado).
const CHOFER_HIDDEN_FIELDS = [
  "estado",
  "pagado",
  "pagadoAt",
  "observado",
  "fechaVencimiento",
  "diasRestantes",
  "fueraDePlazo",
  "diasTarde",
  "pagadoFueraDePlazo",
  "comprobante",
  "asignacionMotivo",
  "esperaHasta",
];
const forActor = (actor) => (response) => {
  if (canManageFinance(actor)) return response;
  const visible = { ...response, editable: !response.pagado };
  for (const field of CHOFER_HIDDEN_FIELDS) delete visible[field];
  return visible;
};

const assertNotFuture = (transitAt, now = new Date()) => {
  if (transitAt.getTime() > now.getTime() + 10 * 60 * 1000) {
    throw new AppError("La hora del transito no puede ser futura", 400);
  }
};

const resolveDriverId = (actor, requestedDriverId) => {
  if (!canManageFinance(actor)) return actor.id;
  if (!requestedDriverId) throw new AppError("Elige el chofer del mancato pagamento", 400);
  return requestedDriverId;
};

export const createMancatoForActor = async (actor, data, files) => {
  if (!files?.foto?.[0]) {
    throw new AppError("La foto del mancato pagamento es obligatoria", 400);
  }
  const driverId = resolveDriverId(actor, data.driverId);

  if (await findMancatoByNumero(data.numero)) {
    throw new AppError(`Ya existe un mancato pagamento con el numero ${data.numero}`, 409);
  }

  const now = new Date();
  const transitAt = romeLocalToDate(data.fecha, data.hora);
  assertNotFuture(transitAt, now);

  const id = randomUUID();
  const vencimiento = calcVencimiento(data.fecha);
  // El comprobante de pago lo sube solo la oficina: el chofer solo registra el aviso.
  const comprobanteFile = canManageFinance(actor) ? files.comprobante?.[0] : undefined;

  const uploaded = [];
  try {
    const fotoKey = await uploadAttachment(id, "foto", files.foto[0]);
    uploaded.push(fotoKey);
    let comprobanteKey = null;
    if (comprobanteFile) {
      comprobanteKey = await uploadAttachment(id, "comprobante", comprobanteFile);
      uploaded.push(comprobanteKey);
    }

    const vehicle = await findVehicleByTarga(data.targa);
    // Subido desde dentro de un servicio: va directo a ese servicio y tramo. Si no, A que servicio pertenece este peaje (AUTO / SUGERIDO / EN_ESPERA).
    let assignment;
    if (data.recordId) {
      if (!data.tramo) throw new AppError("Indica si el peaje es de la ida o de la vuelta", 400);
      const service = await resolveServicioParaSubir(actor, data.recordId);
      // Misma regla que al asignar a mano: la targa tiene que ser la de uno de los vehiculos del servicio.
      if (!vehicle || ![service.vehicleId, service.vehiculoFinalId].includes(vehicle.id)) {
        const targasServicio = [service.vehicle?.targa, service.vehiculoFinal?.targa].filter(Boolean).join(" / ");
        throw new AppError(`La targa del peaje (${data.targa}) no coincide con la del servicio ${service.codigo} (${targasServicio}).`, 400);
      }
      assignment = {
        recordId: service.id,
        asignacion: "MANUAL",
        tramo: data.tramo,
        asignacionMotivo: `Subido desde el servicio ${service.codigo}.`,
      };
    } else {
      assignment = await matchMancato({
        vehicleId: vehicle?.id ?? null,
        driverId,
        fechaHoraTransito: transitAt,
      });
    }
    const created = await createMancatoRecord({
      id,
      numero: data.numero,
      targa: data.targa,
      vehicleId: vehicle?.id ?? null,
      driverId,
      createdById: actor.id,
      fecha: dayToDate(data.fecha),
      fechaHoraTransito: transitAt,
      ...assignment,
      fechaVencimiento: vencimiento,
      costo: data.costo,
      sitioWeb: data.sitioWeb ?? null,
      entrada: data.entrada ?? null,
      salida: data.salida ?? null,
      comentarios: data.comentarios ?? null,
      fotoKey,
      comprobanteKey,
      // Subir el comprobante de pago al registrar ya lo deja como pagado.
      pagado: Boolean(comprobanteKey),
      pagadoAt: comprobanteKey ? now : null,
      // Se subio cuando el plazo ya habia vencido.
      fueraDePlazo: romeDay(now) > dateOnlyToDay(vencimiento),
    });
    return toResponse(created, romeDay()).then(forActor(actor));
  } catch (err) {
    await Promise.all(uploaded.map((key) => deleteObject(key).catch(() => {})));
    throw err;
  }
};

const ORDER_BY_ESTADO = {
  // Lo mas urgente primero: el que vence antes (o lleva mas tiempo vencido).
  PENDIENTE: [{ fechaVencimiento: "asc" }, { createdAt: "asc" }],
  VENCIDO: [{ fechaVencimiento: "asc" }, { createdAt: "asc" }],
  HISTORIAL_VENCIDO: [{ fechaVencimiento: "desc" }, { createdAt: "desc" }],
  OBSERVADO: [{ fechaVencimiento: "asc" }, { createdAt: "asc" }],
  PAGADO: [{ pagadoAt: "desc" }, { createdAt: "desc" }],
};

const ORDER_BY_ORDEN = {
  recientes: [{ fecha: "desc" }, { createdAt: "desc" }],
  antiguos: [{ fecha: "asc" }, { createdAt: "asc" }],
  monto: [{ costo: "desc" }, { createdAt: "desc" }],
};

// Sin "orden" explicito, cada estado tiene su orden natural (ver ORDER_BY_ESTADO).
const orderByFor = (query) =>
  ORDER_BY_ORDEN[query.orden] ??
  ORDER_BY_ESTADO[query.estado] ?? [{ fechaVencimiento: "asc" }, { createdAt: "asc" }];

export const listMancatosForActor = async (actor, query) => {
  const today = romeDay();
  const where = buildWhere(actor, query, today);
  const { page, pageSize } = query;

  const [total, rows] = await Promise.all([
    countMancatos(where),
    findMancatos({
      where,
      orderBy: orderByFor(query),
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  const items = await Promise.all(rows.map((m) => toResponse(m, today).then(forActor(actor))));
  return { items, total, page, pageSize };
};

// Informe (Excel/PDF) de la oficina: todos los mancati que cumplen los filtros de la lista, en formato de respuesta.
const EXPORT_MAX = 3000;
export const exportMancatosForActor = async (actor, query) => {
  if (!canManageFinance(actor)) throw new AppError("Solo la oficina puede descargar el informe", 403);
  const today = romeDay();
  const where = buildWhere(actor, query, today);
  const rows = await findMancatos({ where, orderBy: orderByFor(query), skip: 0, take: EXPORT_MAX });
  const items = await Promise.all(rows.map((m) => toResponse(m, today)));
  return { items, today };
};

// Cantidad y total en plata por estado, respetando los filtros (menos el de estado):
// encabezado de cada acordeon sin traer las filas.
export const getMancatoSummaryForActor = async (actor, query) => {
  const today = romeDay();
  const entries = await Promise.all(
    ["VENCIDO", "PENDIENTE", "OBSERVADO", "HISTORIAL_VENCIDO", "PAGADO"].map(async (estado) => {
      const where = buildWhere(actor, { ...query, estado }, today);
      const [count, total] = await Promise.all([countMancatos(where), sumMancatosCosto(where)]);
      return [estado, { count, total }];
    })
  );
  return Object.fromEntries(entries);
};

// Resumen por mes (de la fecha del transito) para los acordeones por mes: cuantos hay, cuanto suman y como se reparten por estado. Una
// sola lectura liviana (fecha, costo, pagado, vencimiento) en vez de una consulta por mes.
export const getMancatoMesesForActor = async (actor, query) => {
  const today = romeDay();
  const where = buildWhere(actor, { ...query, estado: undefined }, today);
  const rows = await findMancatosForStats(where);
  const months = new Map();
  for (const row of rows) {
    const mes = dateOnlyToDay(row.fecha).slice(0, 7);
    if (!months.has(mes)) {
      months.set(mes, {
        mes,
        count: 0,
        total: 0,
        PENDIENTE: { count: 0, total: 0 },
        VENCIDO: { count: 0, total: 0 },
        HISTORIAL_VENCIDO: { count: 0, total: 0 },
        OBSERVADO: { count: 0, total: 0 },
        PAGADO: { count: 0, total: 0 },
      });
    }
    const entry = months.get(mes);
    const costo = Number(row.costo);
    const estado = deriveEstado(row, today);
    entry.count += 1;
    entry.total += costo;
    entry[estado].count += 1;
    entry[estado].total += costo;
  }
  const round = (n) => Math.round(n * 100) / 100;
  return [...months.values()]
    .sort((a, b) => b.mes.localeCompare(a.mes))
    .map((m) => ({
      ...m,
      total: round(m.total),
      PENDIENTE: { ...m.PENDIENTE, total: round(m.PENDIENTE.total) },
      VENCIDO: { ...m.VENCIDO, total: round(m.VENCIDO.total) },
      HISTORIAL_VENCIDO: { ...m.HISTORIAL_VENCIDO, total: round(m.HISTORIAL_VENCIDO.total) },
      OBSERVADO: { ...m.OBSERVADO, total: round(m.OBSERVADO.total) },
      PAGADO: { ...m.PAGADO, total: round(m.PAGADO.total) },
    }));
};

export const getMancatoForActor = async (actor, id) => {
  const mancato = await findMancatoById(id);
  if (!mancato) throw new AppError("Mancato pagamento no encontrado", 404);
  assertAccess(actor, mancato);
  return toResponse(mancato, romeDay()).then(forActor(actor));
};

// El chofer solo puede tocar estos campos y solo mientras no este pagado; OWNER/ADMIN
// pueden todo (incluido marcar pagado/pendiente y cambiar la fecha, que recalcula el
// vencimiento). La fecha de vencimiento y la de registro nunca se reciben: las calcula el sistema.
const CHOFER_EDITABLE = ["targa", "costo", "sitioWeb", "comentarios"];

export const updateMancatoForActor = async (actor, id, data, files) => {
  const current = await findMancatoById(id);
  if (!current) throw new AppError("Mancato pagamento no encontrado", 404);
  assertAccess(actor, current);

  const privileged = canManageFinance(actor);
  if (!privileged && current.pagado) {
    throw new AppError("Este mancato pagamento ya esta pagado y no se puede modificar", 403);
  }

  const changes = privileged
    ? { ...data }
    : Object.fromEntries(Object.entries(data).filter(([key]) => CHOFER_EDITABLE.includes(key)));

  if (changes.numero && changes.numero !== current.numero && (await findMancatoByNumero(changes.numero))) {
    throw new AppError(`Ya existe un mancato pagamento con el numero ${changes.numero}`, 409);
  }

  const payload = {};
  for (const key of ["numero", "targa", "costo", "sitioWeb", "comentarios"]) {
    if (changes[key] !== undefined) payload[key] = changes[key];
  }
  if (changes.targa) {
    payload.vehicleId = (await findVehicleByTarga(changes.targa))?.id ?? null;
  }
  if (privileged && changes.driverId) payload.driverId = changes.driverId;

  // Si cambia algo que decide a que servicio pertenece (dia, hora, targa o chofer) se vuelve a
  // evaluar, salvo que la oficina ya lo haya fijado (CONFIRMADO / MANUAL).
  if (changes.fecha || changes.hora || changes.targa || (privileged && changes.driverId)) {
    const day = changes.fecha ?? dateOnlyToDay(current.fecha);
    const hhmm = changes.hora ?? (current.fechaHoraTransito ? romeHHMM(current.fechaHoraTransito) : null);
    if (hhmm) {
      payload.fechaHoraTransito = romeLocalToDate(day, hhmm);
      assertNotFuture(payload.fechaHoraTransito);
    }
    if (!["CONFIRMADO", "MANUAL"].includes(current.asignacion)) {
      Object.assign(
        payload,
        await matchMancato({
          vehicleId: "vehicleId" in payload ? payload.vehicleId : current.vehicleId,
          driverId: payload.driverId ?? current.driverId,
          fechaHoraTransito: payload.fechaHoraTransito ?? current.fechaHoraTransito,
        })
      );
    }
  }

  // Decision de la oficina: elegir el servicio a mano, dejarlo "fuera del horario laboral" o
  // confirmar el que propuso el sistema.
  if (privileged && changes.recordId !== undefined) {
    if (changes.recordId === null) {
      Object.assign(payload, {
        recordId: null,
        asignacion: "MANUAL",
        tramo: null,
        asignacionMotivo: "La oficina lo dejo sin servicio.",
      });
    } else {
      const service = await findRecordForAssignment(changes.recordId);
      if (!service) throw new AppError("Servicio no encontrado", 404);
      if (!canAccessRecordArea(actor, service)) {
        throw new AppError("No tienes permisos sobre ese servicio", 403);
      }
      // La targa del peaje tiene que ser la de uno de los vehiculos del servicio: asi un peaje no se sube por error al servicio de otra furgoneta.
      const mancatoVehicleId = "vehicleId" in payload ? payload.vehicleId : current.vehicleId;
      const mancatoTarga = payload.targa ?? current.targa;
      if (!mancatoVehicleId) {
        throw new AppError(
          `La targa ${mancatoTarga} de este mancato no esta registrada en Vehiculos: corrige la targa antes de asignarlo a un servicio.`,
          400
        );
      }
      if (![service.vehicleId, service.vehiculoFinalId].includes(mancatoVehicleId)) {
        const targasServicio = [service.vehicle?.targa, service.vehiculoFinal?.targa].filter(Boolean).join(" / ");
        throw new AppError(
          `La targa del mancato (${mancatoTarga}) no coincide con la del servicio ${service.codigo} (${targasServicio}). Corrige la targa del mancato o elige un servicio de ${mancatoTarga}.`,
          400
        );
      }
      const transit = payload.fechaHoraTransito ?? current.fechaHoraTransito;
      Object.assign(payload, {
        recordId: service.id,
        asignacion: "MANUAL",
        tramo: transit ? tramoForService(service, transit) : null,
        asignacionMotivo: `Asignado a mano al servicio ${service.codigo}.`,
      });
    }
  } else if (privileged && changes.confirmar) {
    if (!current.recordId || !["SUGERIDO", "AUTO"].includes(current.asignacion)) {
      throw new AppError("No hay una asignacion para confirmar", 400);
    }
    payload.asignacion = "CONFIRMADO";
    payload.asignacionMotivo = `${current.asignacionMotivo ?? ""} Confirmado por la oficina.`.trim();
  }
  if (privileged && changes.fecha) {
    const vencimiento = calcVencimiento(changes.fecha);
    payload.fecha = dayToDate(changes.fecha);
    payload.fechaVencimiento = vencimiento;
    payload.fueraDePlazo = romeDay(current.createdAt) > dateOnlyToDay(vencimiento);
  }

  const oldKeys = [];
  const uploaded = [];
  try {
    if (files?.foto?.[0]) {
      payload.fotoKey = await uploadAttachment(id, "foto", files.foto[0]);
      uploaded.push(payload.fotoKey);
      if (current.fotoKey) oldKeys.push(current.fotoKey);
    }
    if (privileged && files?.comprobante?.[0]) {
      payload.comprobanteKey = await uploadAttachment(id, "comprobante", files.comprobante[0]);
      uploaded.push(payload.comprobanteKey);
      if (current.comprobanteKey) oldKeys.push(current.comprobanteKey);
      // Subir el comprobante de pago lo deja pagado.
      if (!current.pagado) {
        payload.pagado = true;
        payload.pagadoAt = new Date();
      }
    }
    // Solo la oficina marca o quita "Observado".
    if (privileged && changes.observado !== undefined) payload.observado = changes.observado;
    if (privileged && changes.pagado !== undefined && payload.pagado === undefined) {
      payload.pagado = changes.pagado;
      payload.pagadoAt = changes.pagado ? (current.pagadoAt ?? new Date()) : null;
    }

    if (Object.keys(payload).length === 0) {
      return toResponse(current, romeDay()).then(forActor(actor));
    }

    const updated = await updateMancatoById(id, payload);
    await Promise.all(oldKeys.map((key) => deleteObject(key).catch(() => {})));
    return toResponse(updated, romeDay()).then(forActor(actor));
  } catch (err) {
    await Promise.all(uploaded.map((key) => deleteObject(key).catch(() => {})));
    throw err;
  }
};

export const deleteMancatoForActor = async (actor, id) => {
  if (!canManageFinance(actor)) {
    throw new AppError("No tienes permisos para realizar esta accion", 403);
  }
  const mancato = await findMancatoById(id);
  if (!mancato) throw new AppError("Mancato pagamento no encontrado", 404);
  assertAccess(actor, mancato);

  await Promise.all(
    [mancato.fotoKey, mancato.comprobanteKey].filter(Boolean).map((key) => deleteObject(key))
  );
  await deleteMancatoById(id);
};

const MONTH_LABELS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const SERIES_MONTHS = 6;
const MAX_TOP_CHOFERES = 4;
const POR_VENCER_DIAS = 3;
const VENCIDO_GRAVE_DIAS = 30;

const pctChange = (current, previous) =>
  previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;

// Ultimo dia (YYYY-MM-DD) de un mes dado como { year, month0 }.
const lastDayOfMonth = (year, month0) =>
  new Date(Date.UTC(year, month0 + 1, 0)).toISOString().slice(0, 10);

// Estadisticas para el encabezado de Mancato Pagamento: deuda abierta (sin pagar) hoy y
// al cierre de cada mes, para ver la evolucion y comparar contra el mes anterior.
// "Abierto el dia D" = ya estaba registrado ese dia y todavia no estaba pagado.
export const getMancatoStatsForActor = async (actor, query) => {
  const today = romeDay();
  const where = buildWhere(actor, query, today);
  const [rows, totalChoferes] = await Promise.all([
    findMancatosForStats(where),
    canManageFinance(actor) ? countActiveChoferes() : Promise.resolve(null),
  ]);

  const items = rows.map((r) => ({
    costo: Number(r.costo),
    fechaDay: dateOnlyToDay(r.fecha),
    vencimientoDay: dateOnlyToDay(r.fechaVencimiento),
    createdDay: romeDay(r.createdAt),
    pagado: r.pagado,
    pagadoDay: r.pagadoAt ? romeDay(r.pagadoAt) : null,
    asignacion: displayAsignacion(r),
    driverId: r.driverId,
    driverName: r.driver ? `${r.driver.nombre} ${r.driver.apellido}` : "Sin chofer",
  }));

  const openAt = (day) =>
    items.filter((i) => i.createdDay <= day && (!i.pagado || (i.pagadoDay && i.pagadoDay > day)));
  const totalOf = (list) => Math.round(list.reduce((sum, i) => sum + i.costo, 0) * 100) / 100;
  const avgAge = (list, day) =>
    list.length === 0
      ? 0
      : Math.round((list.reduce((sum, i) => sum + Math.max(0, dayDiff(i.fechaDay, day)), 0) / list.length) * 10) / 10;

  const [year, month] = today.split("-").map(Number);
  const month0 = month - 1;

  // Total del año en curso (sin tocar las fechas del filtro) y, si hay un rango o mes elegido, el total de ese periodo.
  const hasRange = Boolean(query.from || query.to);
  const yearRows = hasRange
    ? await findMancatosForStats(buildWhere(actor, { ...query, from: `${year}-01-01`, to: `${year}-12-31` }, today))
    : rows.filter((r) => dateOnlyToDay(r.fecha).startsWith(String(year)));
  const sumUp = (list) => {
    const round = (n) => Math.round(n * 100) / 100;
    const paid = list.filter((r) => r.pagado);
    const unpaid = list.filter((r) => !r.pagado);
    const add = (l) => l.reduce((sum, r) => sum + Number(r.costo), 0);
    return { count: list.length, total: round(add(list)), pagado: round(add(paid)), porPagar: round(add(unpaid)) };
  };
  const totales = { anio: year, anual: sumUp(yearRows), periodo: hasRange ? sumUp(rows) : null };

  // Cierre de cada uno de los ultimos meses (el actual llega hasta hoy).
  const serie = [];
  for (let back = SERIES_MONTHS - 1; back >= 0; back -= 1) {
    const ref = new Date(Date.UTC(year, month0 - back, 1));
    const day = back === 0 ? today : lastDayOfMonth(ref.getUTCFullYear(), ref.getUTCMonth());
    serie.push({ label: MONTH_LABELS[ref.getUTCMonth()], value: totalOf(openAt(day)) });
  }

  const open = openAt(today);
  const prevMonthEnd = lastDayOfMonth(year, month0 - 1);
  const openPrev = openAt(prevMonthEnd);

  // Deuda por chofer (mayores primero), el resto agrupado en "Otros".
  const byDriver = new Map();
  for (const i of open) {
    const key = i.driverId ?? "none";
    const entry = byDriver.get(key) ?? { driverId: i.driverId, nombre: i.driverName, count: 0, total: 0 };
    entry.count += 1;
    entry.total += i.costo;
    byDriver.set(key, entry);
  }
  const ranked = [...byDriver.values()]
    .map((e) => ({ ...e, total: Math.round(e.total * 100) / 100 }))
    .sort((a, b) => b.total - a.total);
  const porChofer = ranked.slice(0, MAX_TOP_CHOFERES);
  const rest = ranked.slice(MAX_TOP_CHOFERES);
  if (rest.length > 0) {
    porChofer.push({
      driverId: null,
      nombre: "Otros",
      count: rest.reduce((sum, e) => sum + e.count, 0),
      total: Math.round(rest.reduce((sum, e) => sum + e.total, 0) * 100) / 100,
    });
  }

  const vencidos = open.filter((i) => i.vencimientoDay < today);
  const porVencer = open.filter((i) => {
    const dias = dayDiff(today, i.vencimientoDay);
    return dias >= 0 && dias <= POR_VENCER_DIAS;
  });
  const vencidosGraves = vencidos.filter((i) => dayDiff(i.vencimientoDay, today) > VENCIDO_GRAVE_DIAS);
  const totalPorPagar = totalOf(open);

  return {
    totales,
    totalPorPagar,
    totalPorPagarDeltaPct: pctChange(totalPorPagar, totalOf(openPrev)),
    avisosAbiertos: open.length,
    avisosTotales: items.length,
    choferesConDeuda: new Set(open.map((i) => i.driverId).filter(Boolean)).size,
    totalChoferes,
    antiguedadMediaDias: avgAge(open, today),
    antiguedadMediaDeltaPct: pctChange(avgAge(open, today), avgAge(openPrev, prevMonthEnd)),
    porChofer,
    serie,
    serieDeltaPct: pctChange(serie.at(-1).value, serie.at(-2)?.value ?? 0),
    recomendacion: {
      vencidos: vencidos.length,
      vencidosMasDe30Dias: vencidosGraves.length,
      porVencer3Dias: porVencer.length,
      totalVencido: totalOf(vencidos),
      // Asignacion a servicios: lo que la oficina debe mirar.
      sugeridos: items.filter((i) => i.asignacion === "SUGERIDO").length,
      enEspera: items.filter((i) => i.asignacion === "EN_ESPERA").length,
      fueraDeHorario: items.filter((i) => i.asignacion === "FUERA_DE_HORARIO").length,
    },
  };
};

// Servicios del vehiculo cerca del transito, para que la oficina elija a mano el correcto.
export const listMancatoCandidatesForActor = async (actor, id) => {
  if (!canManageFinance(actor)) throw new AppError("No tienes permisos para realizar esta accion", 403);
  const mancato = await findMancatoById(id);
  if (!mancato) throw new AppError("Mancato pagamento no encontrado", 404);
  assertAccess(actor, mancato);
  const candidates = await listCandidatesForMancato(mancato);
  const areaWhere = recordAreaWhere(actor);
  if (!areaWhere || candidates.length === 0) return candidates;
  // Un Responsable solo puede elegir servicios de sus areas.
  const allowed = new Set(
    (await findRecordIdsInArea(candidates.map((c) => c.id), areaWhere)).map((r) => r.id)
  );
  return candidates.filter((c) => allowed.has(c.id));
};

// Vuelve a evaluar todos los mancatos que la oficina no fijo a mano (p. ej. despues de
// completar muchas Fechas de retiro).
export const rematchMancatosForActor = async (actor) => {
  if (!canManageFinance(actor)) throw new AppError("No tienes permisos para realizar esta accion", 403);
  return rematchAll();
};

// Reevaluacion de un mes (la pide el Admin): vuelve a decidir a que servicio pertenece cada peaje del mes con las reglas de siempre (misma targa,
// la hora del transito y el chofer, ver mancatoMatching.service.js). Pensado para datos importados de otra app, donde solo se conocen los datos del
// peaje. Con aplicar=false solo SIMULA y devuelve lo que cambiaria; con aplicar=true lo guarda.
//  - Un peaje asignado al servicio de OTRA targa siempre se corrige (es un error).
//  - Los que el sistema asigno solo (AUTO/SUGERIDO/CONFIRMADO) o esperan servicio se reasignan.
//  - Los que la oficina fijo a mano (MANUAL) con la misma targa solo se tocan con incluirFijados; si no, quedan listados para que los revises.
//  - Sin hora de transito o sin targa registrada no hay forma de asignarlos: se listan para completarlos.
const REEVALUAR_MAX_LISTA = 400;

export const reevaluarMesForActor = async (actor, { month, aplicar = false, incluirFijados = false }) => {
  if (actor.cargo !== "OWNER") throw new AppError("Solo el Admin puede reevaluar los mancatos de un mes", 403);
  const [y, m] = month.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(y, m, 1));
  const rows = await findMancatosOfMonth({ from, to });

  const resumen = { total: rows.length, sinCambios: 0, cambian: 0, cruzados: 0, fijadosSinTocar: 0, sinHora: 0, sinTarga: 0 };
  const cambios = [];
  const fijadosSinTocar = [];
  const noAsignables = [];

  const base = (r) => ({ id: r.id, numero: r.numero, targa: r.targa, transitoAt: r.fechaHoraTransito, fecha: r.fecha });
  const evaluate = async (r) => {
    if (!r.fechaHoraTransito) return { kind: "sinHora" };
    if (!r.vehicleId) return { kind: "sinTarga" };
    return { kind: "ok", next: await matchMancato({ vehicleId: r.vehicleId, driverId: r.driverId, fechaHoraTransito: r.fechaHoraTransito }) };
  };

  for (let i = 0; i < rows.length; i += 8) {
    const slice = rows.slice(i, i + 8);
    const results = await Promise.all(slice.map(evaluate));
    for (const [k, r] of slice.entries()) {
      const res = results[k];
      if (res.kind === "sinHora") {
        resumen.sinHora += 1;
        noAsignables.push({ ...base(r), motivo: "No tiene hora de transito: agrega la hora para poder asignarlo." });
        continue;
      }
      if (res.kind === "sinTarga") {
        resumen.sinTarga += 1;
        noAsignables.push({ ...base(r), motivo: `La targa ${r.targa} no esta registrada en Vehiculos.` });
        continue;
      }
      const { next } = res;
      const cruzado = Boolean(r.record) && r.vehicleId !== r.record.vehicleId && r.vehicleId !== r.record.vehiculoFinalId;
      if ((next.recordId ?? null) === (r.recordId ?? null)) {
        resumen.sinCambios += 1;
        continue;
      }
      const fijado = r.asignacion === "MANUAL";
      const item = {
        ...base(r),
        categoria: cruzado ? "CRUZADO" : !r.recordId ? "NUEVO" : next.recordId ? "REASIGNADO" : "SIN_SERVICIO",
        fijado,
        antes: { codigo: r.record?.codigo ?? null, asignacion: r.asignacion },
        despues: { recordId: next.recordId, asignacion: next.asignacion, motivo: next.asignacionMotivo },
        next,
      };
      if (fijado && !cruzado && !incluirFijados) {
        resumen.fijadosSinTocar += 1;
        fijadosSinTocar.push(item);
        continue;
      }
      if (cruzado) resumen.cruzados += 1;
      resumen.cambian += 1;
      cambios.push(item);
    }
  }

  // El codigo del servicio nuevo, para mostrarlo.
  const ids = [...new Set([...cambios, ...fijadosSinTocar].map((c) => c.despues.recordId).filter(Boolean))];
  const codigos = new Map();
  for (const id of ids) codigos.set(id, (await findRecordForAssignment(id))?.codigo ?? null);

  if (aplicar) {
    for (const c of cambios) await updateMancatoAssignment(c.id, c.next);
  }

  const lista = (items) =>
    items.slice(0, REEVALUAR_MAX_LISTA).map(({ next, ...c }) => ({ ...c, despues: { ...c.despues, codigo: codigos.get(c.despues.recordId) ?? null } }));
  return {
    month,
    aplicado: Boolean(aplicar),
    incluirFijados: Boolean(incluirFijados),
    resumen,
    cambios: lista(cambios),
    fijadosSinTocar: lista(fijadosSinTocar),
    noAsignables: noAsignables.slice(0, REEVALUAR_MAX_LISTA),
  };
};
