import { prisma } from "../config/prisma.js";
import { canManageFinance } from "../utils/financeAccess.js";
import { randomUUID } from "node:crypto";
import { buildLocalDateRange } from "../utils/dateRange.js";
import {
  countActiveChoferes,
  countMultas,
  createMulta as createMultaRecord,
  deleteMultaById,
  findMultaById,
  findAssignedDrivers,
  findMultaByNumero,
  findMultas,
  findMultasForStats,
  findDatiPendientesBefore,
  findOpenMultasDueBefore,
  findServicesByVehicleInRange,
  findVehicleByTarga,
  sumMultasCosto,
  updateMultaById,
} from "../models/multa.model.js";
import { deleteObject, getSignedUrlForKey, uploadObject } from "./storage.service.js";
import { compressImage } from "../utils/imageProcessor.js";
import { actorAreaKeys, canAccessAreaKey, multaAreaWhere, recordAreaWhere } from "../utils/areaAccess.js";
import { AppError } from "../utils/AppError.js";
import { findOfficeUserIdsForArea } from "../models/user.model.js";
import { sendPushToUserIds } from "./pushNotification.service.js";
import { romeDay } from "../utils/romeTime.js";
import { GESTOR_MULTAS_POR_DEFECTO } from "../constants/multas.js";

const DAY_MS = 24 * 60 * 60 * 1000;
// Si el verbale no trae vencimiento cargado, se usa recepcion + 60 dias (lo habitual para
// pagar una multa de transito desde que se notifica). El verbale manda: se puede cambiar.
const PLAZO_POR_DEFECTO_DIAS = 60;


const dayToDate = (day) => new Date(`${day}T00:00:00.000Z`);
const dayDiff = (fromDay, toDay) => Math.round((dayToDate(toDay) - dayToDate(fromDay)) / DAY_MS);
const addDays = (day, days) => new Date(dayToDate(day).getTime() + days * DAY_MS);
const dateOnlyToDay = (date) => date.toISOString().slice(0, 10);
const addDaysDay = (day, days) => dateOnlyToDay(addDays(day, days));

// Pendiente / Vencido / Pagado nunca se guardan: se derivan de pagado + fechaVencimiento.
const deriveEstado = (m, today) => {
  if (m.pagado) return "PAGADO";
  return dateOnlyToDay(m.fechaVencimiento) < today ? "VENCIDO" : "PENDIENTE";
};

const estadoWhere = (estado, today) => {
  const todayDate = dayToDate(today);
  if (estado === "PAGADO") return { pagado: true };
  if (estado === "VENCIDO") return { pagado: false, fechaVencimiento: { lt: todayDate } };
  if (estado === "PENDIENTE") return { pagado: false, fechaVencimiento: { gte: todayDate } };
  return {};
};

// El chofer solo ve las suyas; OWNER/ADMIN ven todas y pueden filtrar por chofer.
const buildWhere = (actor, filters, today) => {
  const and = [];
  if (!canManageFinance(actor)) and.push({ driverId: actor.id });
  else if (filters.driverId) and.push({ driverId: filters.driverId });
  // Un Responsable solo ve las multas de sus areas (las que no tienen area, solo los Admin).
  const areaWhere = multaAreaWhere(actor);
  if (areaWhere) and.push(areaWhere);

  if (filters.estado) and.push(estadoWhere(filters.estado, today));
  if (filters.targa) {
    and.push({ targa: { contains: filters.targa.replace(/\s+/g, "").toUpperCase() } });
  }
  if (filters.from) and.push({ fechaRecepcion: { gte: dayToDate(filters.from) } });
  if (filters.to) and.push({ fechaRecepcion: { lte: dayToDate(filters.to) } });
  if (filters.quienPaga) and.push({ quienPaga: filters.quienPaga });
  if (filters.descuentoPendiente === "true") and.push({ quienPaga: "A_DESCONTAR", descontado: false });
  if (filters.titular) and.push({ titular: filters.titular === "SIN" ? null : filters.titular });
  if (filters.gestor) {
    and.push(filters.gestor === "SIN" ? { gestor: null } : { gestor: { equals: filters.gestor, mode: "insensitive" } });
  }
  if (filters.datiEstado === "VENCIDO") {
    and.push({ datiEstado: "PENDIENTE", datiLimite: { lt: dayToDate(today) } });
  } else if (filters.datiEstado === "SEMANA") {
    and.push({ datiEstado: "PENDIENTE", datiLimite: { gte: dayToDate(today), lte: dayToDate(addDaysDay(today, 7)) } });
  } else if (filters.datiEstado) {
    and.push({ datiEstado: filters.datiEstado });
  }
  if (filters.q) {
    const q = filters.q;
    and.push({
      OR: [
        { numeroVerbale: { contains: q, mode: "insensitive" } },
        { targa: { contains: q.replace(/\s+/g, ""), mode: "insensitive" } },
        { comentarios: { contains: q, mode: "insensitive" } },
        { driver: { is: { nombre: { contains: q, mode: "insensitive" } } } },
        { driver: { is: { apellido: { contains: q, mode: "insensitive" } } } },
      ],
    });
  }
  return and.length > 0 ? { AND: and } : {};
};

const assertAccess = (actor, multa) => {
  // El chofer solo ve las suyas que la oficina le envio.
  if (multa.driverId === actor.id && (canManageFinance(actor) || multa.enviadaChoferAt)) return;
  if (canManageFinance(actor) && canAccessAreaKey(actor, multa.area)) return;
  throw new AppError("No tienes permisos para realizar esta accion", 403);
};

const assertPrivileged = (actor) => {
  if (!canManageFinance(actor)) {
    throw new AppError("Solo la oficina puede cargar o modificar multas", 403);
  }
};

// PDFs tal cual; imagenes comprimidas y normalizadas a webp (mismo criterio que el resto).
const processFile = async (file) => {
  if (file.mimetype === "application/pdf") {
    return { buffer: file.buffer, mimeType: "application/pdf", ext: "pdf" };
  }
  const buffer = await compressImage(file.buffer);
  return { buffer, mimeType: "image/webp", ext: "webp" };
};

const uploadAttachment = async (id, kind, file) => {
  const { buffer, mimeType, ext } = await processFile(file);
  const key = `multas/${id}/${kind}-${Date.now()}-${randomUUID()}.${ext}`;
  await uploadObject(key, buffer, mimeType);
  return key;
};

const link = (x) =>
  x ? { id: x.id, numeroVerbale: x.numeroVerbale, targa: x.targa, fechaInfraccion: x.fechaInfraccion, costo: Number(x.costo) } : null;

// La multa original de una sancion por datos del conductor: tiene que existir y no ser ella misma.
const resolveMultaOrigen = async (id, selfId) => {
  if (id === undefined) return undefined;
  if (id === null) return null;
  if (id === selfId) throw new AppError("Una multa no puede ser su propia multa original", 400, { multaOrigenId: ["Elige otra multa"] });
  if (!(await findMultaById(id))) throw new AppError("La multa original no existe", 400, { multaOrigenId: ["La multa original no existe"] });
  return id;
};

const person = (p) => (p ? { id: p.id, nombre: p.nombre, apellido: p.apellido } : null);

const attachment = async (key) =>
  key ? { url: await getSignedUrlForKey(key), esPdf: key.endsWith(".pdf") } : null;

// El bucket es privado: la respuesta lleva URLs firmadas frescas, nunca la key interna.
const toResponse = async (m, today) => {
  const vencimientoDay = dateOnlyToDay(m.fechaVencimiento);
  const [multa, comprobante, comprobanteChofer] = await Promise.all([
    attachment(m.multaKey),
    attachment(m.comprobanteKey),
    attachment(m.comprobanteChoferKey),
  ]);
  return {
    id: m.id,
    numeroVerbale: m.numeroVerbale,
    targa: m.targa,
    vehicleId: m.vehicleId,
    driver: person(m.driver),
    registradoPor: person(m.createdBy),
    fechaInfraccion: m.fechaInfraccion,
    horaInfraccion: m.horaInfraccion,
    fechaRecepcion: m.fechaRecepcion,
    fechaVencimiento: m.fechaVencimiento,
    costo: Number(m.costo),
    quienPaga: m.quienPaga,
    area: m.area,
    titular: m.titular ?? null,
    gestor: m.gestor ?? null,
    enviadaChoferAt: m.enviadaChoferAt ?? null,
    descontado: m.descontado,
    descontadoAt: m.descontadoAt,
    comentarios: m.comentarios,
    multa,
    comprobante,
    comprobanteChofer,
    comprobanteChoferAt: m.comprobanteChoferAt,
    // El chofer mando su comprobante y la oficina todavia no lo confirmo.
    comprobantePendiente: Boolean(m.comprobanteChoferAt) && !m.pagado,
    estado: deriveEstado(m, today),
    pagado: m.pagado,
    pagadoAt: m.pagadoAt,
    // Negativo = vencida hace N dias; 0 = vence hoy.
    diasRestantes: dayDiff(today, vencimientoDay),
    pagadoFueraDePlazo: Boolean(m.pagadoAt) && romeDay(m.pagadoAt) > vencimientoDay,
    // Datos del conductor (art. 126-bis): plazo legal y si ya se comunicaron.
    puntosPatente: m.puntosPatente,
    datiEstado: m.datiEstado ?? null,
    datiLimite: m.datiLimite ?? null,
    datiEnviadoAt: m.datiEnviadoAt ?? null,
    datiConductor: m.datiConductor ?? null,
    // Dias hasta el limite legal para mandar los datos (negativo = ya vencio); null si no aplica.
    datiDiasRestantes: m.datiLimite ? dayDiff(today, dateOnlyToDay(m.datiLimite)) : null,
    // Sancion por no comunicar los datos (art. 126-bis c.2) <-> multa original.
    multaOrigen: link(m.multaOrigen),
    sancionesDati: (m.sancionesDati ?? []).map(link),
    // Fecha y hora reales de carga en el sistema: la pone el servidor, no se edita.
    registradoAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
};

// "A descontar" solo tiene sentido si la pago la empresa; si la pago el chofer no hay nada
// que descontar.
const descuentoFields = (quienPaga, descontado, current) => {
  if (quienPaga === "CHOFER_PAGO") return { descontado: false, descontadoAt: null };
  if (descontado === undefined) return {};
  return { descontado, descontadoAt: descontado ? (current?.descontadoAt ?? new Date()) : null };
};

// La infraccion no puede ser posterior a cuando se recibio la multa.
const assertInfraccionBeforeRecepcion = (infraccionDay, recepcionDay) => {
  if (infraccionDay && recepcionDay && infraccionDay > recepcionDay) {
    throw new AppError("La fecha de la infraccion no puede ser posterior a la de recepcion", 400, {
      fechaInfraccion: ["No puede ser posterior a la fecha de recepcion"],
    });
  }
};

// Plazo legal para comunicar los datos del conductor (art. 126-bis): 60 dias desde la notificacion.
const PLAZO_DATI_DIAS = 60;

// Campos de "datos del conductor" con los valores finales: si la multa quita puntos y no hay estado,
// queda PENDIENTE; sin limite cargado se usa recepcion + 60; al marcarla ENVIADO sin fecha, hoy.
const resolveDati = (data, recepcionDay, current) => {
  const out = {};
  const puntos = data.puntosPatente ?? current?.puntosPatente ?? false;
  if (data.puntosPatente !== undefined) out.puntosPatente = data.puntosPatente;
  let estado = data.datiEstado !== undefined ? data.datiEstado : (current?.datiEstado ?? null);
  if (puntos && !estado) estado = "PENDIENTE";
  if (estado !== (current?.datiEstado ?? null) || data.datiEstado !== undefined) out.datiEstado = estado;

  let limiteDay = data.datiLimite !== undefined ? data.datiLimite : current?.datiLimite ? dateOnlyToDay(current.datiLimite) : null;
  if (!limiteDay && (puntos || estado)) limiteDay = addDaysDay(recepcionDay, PLAZO_DATI_DIAS);
  const currentLimite = current?.datiLimite ? dateOnlyToDay(current.datiLimite) : null;
  if (limiteDay !== currentLimite) out.datiLimite = limiteDay ? dayToDate(limiteDay) : null;

  let enviadoDay =
    data.datiEnviadoAt !== undefined ? data.datiEnviadoAt : current?.datiEnviadoAt ? dateOnlyToDay(current.datiEnviadoAt) : null;
  if (estado === "ENVIADO" && !enviadoDay) enviadoDay = romeDay();
  const currentEnviado = current?.datiEnviadoAt ? dateOnlyToDay(current.datiEnviadoAt) : null;
  if (enviadoDay !== currentEnviado) out.datiEnviadoAt = enviadoDay ? dayToDate(enviadoDay) : null;

  if (data.datiConductor !== undefined) out.datiConductor = data.datiConductor;
  return out;
};

const resolveVencimiento = (recepcionDay, vencimientoDay) => {
  const vencimiento = vencimientoDay ?? dateOnlyToDay(addDays(recepcionDay, PLAZO_POR_DEFECTO_DIAS));
  if (vencimiento < recepcionDay) {
    throw new AppError("La fecha de vencimiento no puede ser anterior a la de recepcion", 400, {
      fechaVencimiento: ["No puede ser anterior a la fecha de recepcion"],
    });
  }
  return dayToDate(vencimiento);
};

// Area a la que se imputa la multa. Un Responsable solo puede usar las suyas (y si tiene una sola, se
// usa esa); el Admin puede dejarla vacia (queda visible solo para los Admin).
const resolveMultaArea = (actor, requested) => {
  const keys = actorAreaKeys(actor);
  if (keys === null) return requested ?? null;
  if (requested) {
    if (!keys.includes(requested)) throw new AppError("No tienes permisos sobre esa area", 403);
    return requested;
  }
  if (keys.length === 1) return keys[0];
  throw new AppError("Elige el area de la multa", 400, { area: ["Elige el area de la multa"] });
};

export const createMultaForActor = async (actor, data, files) => {
  assertPrivileged(actor);
  const area = resolveMultaArea(actor, data.area);
  if (!files?.multa?.[0]) {
    throw new AppError("La foto o PDF de la multa es obligatoria", 400);
  }
  if (await findMultaByNumero(data.numeroVerbale)) {
    throw new AppError(`Ya existe una multa con el verbale ${data.numeroVerbale}`, 409);
  }

  assertInfraccionBeforeRecepcion(data.fechaInfraccion, data.fechaRecepcion);

  const id = randomUUID();
  const now = new Date();
  const vencimiento = resolveVencimiento(data.fechaRecepcion, data.fechaVencimiento);
  const comprobanteFile = files.comprobante?.[0];

  const uploaded = [];
  try {
    const multaKey = await uploadAttachment(id, "multa", files.multa[0]);
    uploaded.push(multaKey);
    let comprobanteKey = null;
    if (comprobanteFile) {
      comprobanteKey = await uploadAttachment(id, "comprobante", comprobanteFile);
      uploaded.push(comprobanteKey);
    }

    const vehicle = await findVehicleByTarga(data.targa);
    const multaOrigenId = (await resolveMultaOrigen(data.multaOrigenId, id)) ?? null;
    // Sancion por datos del conductor sin chofer indicado: el infractor es el de la multa original.
    const driverId = data.driverId ?? (multaOrigenId ? ((await findMultaById(multaOrigenId))?.driverId ?? null) : null);
    const created = await createMultaRecord({
      id,
      numeroVerbale: data.numeroVerbale,
      targa: data.targa,
      vehicleId: vehicle?.id ?? null,
      driverId,
      createdById: actor.id,
      fechaInfraccion: data.fechaInfraccion ? dayToDate(data.fechaInfraccion) : null,
      horaInfraccion: data.fechaInfraccion ? (data.horaInfraccion ?? null) : null,
      fechaRecepcion: dayToDate(data.fechaRecepcion),
      fechaVencimiento: vencimiento,
      costo: data.costo,
      quienPaga: data.quienPaga,
      area,
      titular: data.titular ?? null,
      // Si no se indica, la gestiona el responsable actual de las multas.
      gestor: data.gestor ?? GESTOR_MULTAS_POR_DEFECTO,
      comentarios: data.comentarios ?? null,
      multaKey,
      comprobanteKey,
      ...resolveDati(data, data.fechaRecepcion, null),
      multaOrigenId,
      // Subir el comprobante de pago al cargarla ya la deja como pagada.
      pagado: Boolean(comprobanteKey),
      pagadoAt: comprobanteKey ? now : null,
    });
    return toResponse(created, romeDay());
  } catch (err) {
    await Promise.all(uploaded.map((key) => deleteObject(key).catch(() => {})));
    throw err;
  }
};

// Lo que ve el chofer de sus multas: lo que le afecta, sin notas internas ni quien la cargo. Si la
// paga el, ve el plazo y el estado; si la paga la empresa, solo el importe y si ya se le descuento.
const toChoferResponse = async (m, today) => {
  const [multa, comprobante, comprobanteChofer] = await Promise.all([
    attachment(m.multaKey),
    attachment(m.comprobanteKey),
    attachment(m.comprobanteChoferKey),
  ]);
  const base = {
    id: m.id,
    numeroVerbale: m.numeroVerbale,
    targa: m.targa,
    fechaInfraccion: m.fechaInfraccion,
    horaInfraccion: m.horaInfraccion,
    fechaRecepcion: m.fechaRecepcion,
    costo: Number(m.costo),
    quienPaga: m.quienPaga,
    enviadaAt: m.enviadaChoferAt ?? null,
    multa,
  };
  if (m.quienPaga === "A_DESCONTAR") {
    return { ...base, descontado: m.descontado, descontadoAt: m.descontadoAt };
  }
  const vencimientoDay = dateOnlyToDay(m.fechaVencimiento);
  return {
    ...base,
    fechaVencimiento: m.fechaVencimiento,
    estado: deriveEstado(m, today),
    pagado: m.pagado,
    pagadoAt: m.pagadoAt,
    diasRestantes: dayDiff(today, vencimientoDay),
    comprobante: comprobante ?? comprobanteChofer,
    comprobantePendiente: Boolean(m.comprobanteChoferAt) && !m.pagado,
  };
};

const toActorResponse = (actor, m, today) => (canManageFinance(actor) ? toResponse(m, today) : toChoferResponse(m, today));

const ORDER_BY_ESTADO = {
  // Lo mas urgente primero: la que vence antes (o lleva mas tiempo vencida).
  PENDIENTE: [{ fechaVencimiento: "asc" }, { createdAt: "asc" }],
  VENCIDO: [{ fechaVencimiento: "asc" }, { createdAt: "asc" }],
  PAGADO: [{ pagadoAt: "desc" }, { createdAt: "desc" }],
};

const ORDER_BY_ORDEN = {
  recientes: [{ fechaRecepcion: "desc" }, { createdAt: "desc" }],
  antiguos: [{ fechaRecepcion: "asc" }, { createdAt: "asc" }],
  monto: [{ costo: "desc" }, { createdAt: "desc" }],
  // Lo mas urgente para mandar los datos del conductor primero; las que no aplican, al final.
  datiLimite: [{ datiLimite: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
};

// Sin "orden" explicito, cada estado tiene su orden natural (ver ORDER_BY_ESTADO).
// El id al final desempata: sin eso, dos multas con la misma fecha podrian repetirse o saltarse entre una pagina y la siguiente.
const orderByFor = (query) => [
  ...(ORDER_BY_ORDEN[query.orden] ?? ORDER_BY_ESTADO[query.estado] ?? [{ fechaVencimiento: "asc" }, { createdAt: "asc" }]),
  { id: "asc" },
];

export const listMultasForActor = async (actor, query) => {
  const today = romeDay();
  const where = buildWhere(actor, query, today);
  const { page, pageSize } = query;

  const [total, rows] = await Promise.all([
    countMultas(where),
    findMultas({ where, orderBy: orderByFor(query), skip: (page - 1) * pageSize, take: pageSize }),
  ]);

  const items = await Promise.all(rows.map((m) => toActorResponse(actor, m, today)));
  return { items, total, page, pageSize };
};

// Informe (Excel/PDF): todas las multas que cumplen los filtros de la lista, ya en formato de respuesta. Con el filtro
// de datos del conductor y sin orden elegido, primero el limite legal mas cercano.
const EXPORT_MAX = 2000;
export const exportMultasForActor = async (actor, query) => {
  assertPrivileged(actor);
  const today = romeDay();
  const where = buildWhere(actor, query, today);
  const orden = query.orden ?? (query.datiEstado ? "datiLimite" : undefined);
  const rows = await findMultas({ where, orderBy: orderByFor({ ...query, orden }), skip: 0, take: EXPORT_MAX });
  const items = await Promise.all(rows.map((m) => toActorResponse(actor, m, today)));
  return { items, today };
};

// Cantidad y total en plata por estado, respetando los filtros (menos el de estado):
// encabezado de cada acordeon sin traer las filas.
export const getMultaSummaryForActor = async (actor, query) => {
  const today = romeDay();
  const entries = await Promise.all(
    ["VENCIDO", "PENDIENTE", "PAGADO"].map(async (estado) => {
      const where = buildWhere(actor, { ...query, estado }, today);
      const [count, total] = await Promise.all([countMultas(where), sumMultasCosto(where)]);
      return [estado, { count, total }];
    })
  );
  return Object.fromEntries(entries);
};

export const getMultaForActor = async (actor, id) => {
  const multa = await findMultaById(id);
  if (!multa) throw new AppError("Multa no encontrada", 404);
  assertAccess(actor, multa);
  return toActorResponse(actor, multa, romeDay());
};

export const updateMultaForActor = async (actor, id, data, files) => {
  assertPrivileged(actor);
  const current = await findMultaById(id);
  if (!current) throw new AppError("Multa no encontrada", 404);
  assertAccess(actor, current);

  if (data.numeroVerbale && data.numeroVerbale !== current.numeroVerbale && (await findMultaByNumero(data.numeroVerbale))) {
    throw new AppError(`Ya existe una multa con el verbale ${data.numeroVerbale}`, 409);
  }

  const payload = {};
  for (const key of ["numeroVerbale", "targa", "costo", "comentarios", "quienPaga", "titular", "gestor"]) {
    if (data[key] !== undefined) payload[key] = data[key];
  }
  if (data.targa) payload.vehicleId = (await findVehicleByTarga(data.targa))?.id ?? null;
  if (data.driverId !== undefined) {
    payload.driverId = data.driverId;
    // Si cambia el chofer, la multa deja de estar enviada: la oficina la vuelve a enviar al nuevo.
    if (data.driverId !== current.driverId) payload.enviadaChoferAt = null;
  }
  if (data.area !== undefined) payload.area = resolveMultaArea(actor, data.area);

  // Fechas: validar infraccion <= recepcion <= vencimiento con los valores finales.
  const recepcionDay = data.fechaRecepcion ?? dateOnlyToDay(current.fechaRecepcion);
  const infraccionDay =
    data.fechaInfraccion !== undefined
      ? data.fechaInfraccion
      : current.fechaInfraccion
        ? dateOnlyToDay(current.fechaInfraccion)
        : null;
  assertInfraccionBeforeRecepcion(infraccionDay, recepcionDay);
  if (data.fechaInfraccion !== undefined) {
    payload.fechaInfraccion = data.fechaInfraccion ? dayToDate(data.fechaInfraccion) : null;
    // Sin dia de infraccion la hora no tiene sentido.
    if (!data.fechaInfraccion) payload.horaInfraccion = null;
  }
  if (data.horaInfraccion !== undefined && payload.horaInfraccion === undefined) {
    payload.horaInfraccion = infraccionDay ? data.horaInfraccion : null;
  }
  if (data.fechaRecepcion || data.fechaVencimiento) {
    const vencimientoDay = data.fechaVencimiento ?? dateOnlyToDay(current.fechaVencimiento);
    payload.fechaRecepcion = dayToDate(recepcionDay);
    payload.fechaVencimiento = resolveVencimiento(recepcionDay, vencimientoDay);
  }

  Object.assign(
    payload,
    descuentoFields(payload.quienPaga ?? current.quienPaga, data.descontado, current)
  );
  Object.assign(payload, resolveDati(data, recepcionDay, current));
  const origen = await resolveMultaOrigen(data.multaOrigenId, id);
  if (origen !== undefined) payload.multaOrigenId = origen;
  // Una sancion por datos del conductor tiene el mismo infractor que su multa original: al vincularla, si no se indica
  // otro chofer, toma el de la original.
  if (origen && data.driverId === undefined) {
    const original = await findMultaById(origen);
    if (original?.driverId) payload.driverId = original.driverId;
  }

  const oldKeys = [];
  const uploaded = [];
  try {
    if (files?.multa?.[0]) {
      payload.multaKey = await uploadAttachment(id, "multa", files.multa[0]);
      uploaded.push(payload.multaKey);
      if (current.multaKey) oldKeys.push(current.multaKey);
    }
    if (files?.comprobante?.[0]) {
      payload.comprobanteKey = await uploadAttachment(id, "comprobante", files.comprobante[0]);
      uploaded.push(payload.comprobanteKey);
      if (current.comprobanteKey) oldKeys.push(current.comprobanteKey);
      // Subir el comprobante de pago la deja pagada.
      if (!current.pagado) {
        payload.pagado = true;
        payload.pagadoAt = new Date();
      }
    }
    if (data.pagado !== undefined && payload.pagado === undefined) {
      payload.pagado = data.pagado;
      payload.pagadoAt = data.pagado ? (current.pagadoAt ?? new Date()) : null;
    }
    // Confirmar o reabrir resuelve el comprobante que habia mandado el chofer.
    if (payload.pagado !== undefined && current.comprobanteChoferAt) payload.comprobanteChoferAt = null;

    if (Object.keys(payload).length === 0) {
      return toResponse(current, romeDay());
    }

    const updated = await updateMultaById(id, payload);
    // Mismo infractor en la multa original y en sus sanciones por datos del conductor.
    if (payload.driverId !== undefined) {
      await prisma.multa.updateMany({ where: { multaOrigenId: id }, data: { driverId: payload.driverId } });
    }
    await Promise.all(oldKeys.map((key) => deleteObject(key).catch(() => {})));
    return toResponse(updated, romeDay());
  } catch (err) {
    await Promise.all(uploaded.map((key) => deleteObject(key).catch(() => {})));
    throw err;
  }
};

export const deleteMultaForActor = async (actor, id) => {
  assertPrivileged(actor);
  const multa = await findMultaById(id);
  if (!multa) throw new AppError("Multa no encontrada", 404);
  assertAccess(actor, multa);

  await Promise.all(
    [multa.multaKey, multa.comprobanteKey, multa.comprobanteChoferKey].filter(Boolean).map((key) => deleteObject(key))
  );
  await deleteMultaById(id);
};

const MONTH_LABELS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const SERIES_MONTHS = 6;
const MAX_TOP_CHOFERES = 4;
const MAX_TOP_DESCUENTO = 5;
const POR_VENCER_DIAS = 7;
const VENCIDA_GRAVE_DIAS = 30;

const round2 = (value) => Math.round(value * 100) / 100;
const pctChange = (current, previous) =>
  previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;

// Ultimo dia (YYYY-MM-DD) de un mes dado como (year, month0).
const lastDayOfMonth = (year, month0) =>
  new Date(Date.UTC(year, month0 + 1, 0)).toISOString().slice(0, 10);

// Agrupa por chofer: [{ driverId, nombre, count, total }], mayores primero.
const groupByDriver = (list) => {
  const map = new Map();
  for (const i of list) {
    const key = i.driverId ?? "none";
    const entry = map.get(key) ?? { driverId: i.driverId, nombre: i.driverName, count: 0, total: 0 };
    entry.count += 1;
    entry.total += i.costo;
    map.set(key, entry);
  }
  return [...map.values()].map((e) => ({ ...e, total: round2(e.total) })).sort((a, b) => b.total - a.total);
};

// Estadisticas del encabezado de Multas: deuda abierta (sin pagar) hoy y al cierre de cada
// mes, lo que falta descontar a los choferes y los datos para la recomendacion.
// "Abierta el dia D" = ya estaba cargada ese dia y todavia no estaba pagada.
export const getMultaStatsForActor = async (actor, query) => {
  const today = romeDay();
  const where = buildWhere(actor, query, today);
  const [rows, totalChoferes] = await Promise.all([
    findMultasForStats(where),
    canManageFinance(actor) ? countActiveChoferes() : Promise.resolve(null),
  ]);

  const items = rows.map((r) => ({
    costo: Number(r.costo),
    recepcionDay: dateOnlyToDay(r.fechaRecepcion),
    vencimientoDay: dateOnlyToDay(r.fechaVencimiento),
    createdDay: romeDay(r.createdAt),
    pagado: r.pagado,
    pagadoDay: r.pagadoAt ? romeDay(r.pagadoAt) : null,
    quienPaga: r.quienPaga,
    descontado: r.descontado,
    comprobantePendiente: Boolean(r.comprobanteChoferAt) && !r.pagado,
    driverId: r.driverId,
    driverName: r.driver ? `${r.driver.nombre} ${r.driver.apellido}` : "Sin chofer",
  }));

  // Para el chofer, "por pagar" es solo lo que paga el (lo que paga la empresa se le descuenta aparte).
  const payable = canManageFinance(actor) ? items : items.filter((i) => i.quienPaga === "CHOFER_PAGO");
  const openAt = (day) =>
    payable.filter((i) => i.createdDay <= day && (!i.pagado || (i.pagadoDay && i.pagadoDay > day)));
  const totalOf = (list) => round2(list.reduce((sum, i) => sum + i.costo, 0));
  const avgAge = (list, day) =>
    list.length === 0
      ? 0
      : Math.round((list.reduce((sum, i) => sum + Math.max(0, dayDiff(i.recepcionDay, day)), 0) / list.length) * 10) / 10;

  const [year, month] = today.split("-").map(Number);
  const month0 = month - 1;

  const serie = [];
  for (let back = SERIES_MONTHS - 1; back >= 0; back -= 1) {
    const ref = new Date(Date.UTC(year, month0 - back, 1));
    const day = back === 0 ? today : lastDayOfMonth(ref.getUTCFullYear(), ref.getUTCMonth());
    serie.push({ label: MONTH_LABELS[ref.getUTCMonth()], value: totalOf(openAt(day)) });
  }

  const open = openAt(today);
  const prevMonthEnd = lastDayOfMonth(year, month0 - 1);
  const openPrev = openAt(prevMonthEnd);

  const ranked = groupByDriver(open);
  const porChofer = ranked.slice(0, MAX_TOP_CHOFERES);
  const rest = ranked.slice(MAX_TOP_CHOFERES);
  if (rest.length > 0) {
    porChofer.push({
      driverId: null,
      nombre: "Otros",
      count: rest.reduce((sum, e) => sum + e.count, 0),
      total: round2(rest.reduce((sum, e) => sum + e.total, 0)),
    });
  }

  // Lo que la empresa pago (o va a pagar) y todavia no le descontaron al chofer.
  const descuentoPendiente = items.filter((i) => i.quienPaga === "A_DESCONTAR" && !i.descontado);
  const vencidas = open.filter((i) => i.vencimientoDay < today);
  const porVencer = open.filter((i) => {
    const dias = dayDiff(today, i.vencimientoDay);
    return dias >= 0 && dias <= POR_VENCER_DIAS;
  });
  const vencidasGraves = vencidas.filter((i) => dayDiff(i.vencimientoDay, today) > VENCIDA_GRAVE_DIAS);
  const totalPorPagar = totalOf(open);

  return {
    totalPorPagar,
    totalPorPagarDeltaPct: pctChange(totalPorPagar, totalOf(openPrev)),
    multasAbiertas: open.length,
    multasTotales: payable.length,
    totalChoferes,
    aDescontar: { count: descuentoPendiente.length, total: totalOf(descuentoPendiente) },
    porChoferADescontar: groupByDriver(descuentoPendiente).slice(0, MAX_TOP_DESCUENTO),
    antiguedadMediaDias: avgAge(open, today),
    antiguedadMediaDeltaPct: pctChange(avgAge(open, today), avgAge(openPrev, prevMonthEnd)),
    porChofer,
    serie,
    serieDeltaPct: pctChange(serie.at(-1).value, serie.at(-2)?.value ?? 0),
    recomendacion: {
      vencidas: vencidas.length,
      vencidasMasDe30Dias: vencidasGraves.length,
      porVencer7Dias: porVencer.length,
      totalVencido: totalOf(vencidas),
      aDescontarPendiente: descuentoPendiente.length,
      totalADescontar: totalOf(descuentoPendiente),
      comprobantesPorConfirmar: items.filter((i) => i.comprobantePendiente).length,
    },
  };
};

const HHMM_ES = new Intl.DateTimeFormat("es-AR", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit", hour12: false });
const hhmm = (date) => HHMM_ES.format(date);

// Quien llevaba esa unidad el dia de la infraccion, segun Registros: cada chofer que tuvo
// servicios con ese vehiculo ese dia (con cuantos y de que hora a que hora). Si no hubo
// ninguno, devuelve los choferes que tienen la unidad asignada como habitual.
export const suggestDriversForActor = async (actor, { targa, fecha }) => {
  assertPrivileged(actor);
  const vehicle = await findVehicleByTarga(targa);
  if (!vehicle) return { vehiculoEncontrado: false, candidatos: [], asignados: [] };

  const [year, month, day] = fecha.split("-").map(Number);
  const { gte, lt } = buildLocalDateRange(year, month, day, "Europe/Rome");
  const [services, asignados] = await Promise.all([
    findServicesByVehicleInRange(vehicle.id, gte, lt, recordAreaWhere(actor)),
    findAssignedDrivers(vehicle.id),
  ]);

  const byDriver = new Map();
  for (const service of services) {
    const entry = byDriver.get(service.driver.id) ?? {
      id: service.driver.id,
      nombre: service.driver.nombre,
      apellido: service.driver.apellido,
      servicios: 0,
      desde: hhmm(service.fechaServicio),
      hasta: hhmm(service.fechaServicio),
    };
    entry.servicios += 1;
    entry.hasta = hhmm(service.fechaServicio);
    byDriver.set(service.driver.id, entry);
  }
  const candidatos = [...byDriver.values()].sort((a, b) => b.servicios - a.servicios);

  return { vehiculoEncontrado: true, candidatos, asignados };
};

const ALERT_DAYS = 7;
const ALERT_ITEMS_PER_GROUP = 5;

// Multas que piden atencion para la campanita: vencidas y por vencer (7 dias) sin pagar, y
// lo pendiente de descontar. El chofer solo recibe aviso de las suyas que tiene que pagar
// el mismo (quienPaga = CHOFER_PAGO): las "a descontar" las paga la empresa.
export const getMultaAlertsForActor = async (actor) => {
  const today = romeDay();
  const privileged = canManageFinance(actor);
  const limit = dayToDate(addDaysDay(today, ALERT_DAYS));
  const todayDate = dayToDate(today);
  const areaWhere = multaAreaWhere(actor) ?? {};
  const base = privileged
    ? { pagado: false, ...areaWhere }
    : { pagado: false, driverId: actor.id, quienPaga: "CHOFER_PAGO" };

  const whereVencidas = { ...base, fechaVencimiento: { lt: todayDate } };
  const wherePorVencer = { ...base, fechaVencimiento: { gte: todayDate, lte: limit } };
  const whereDescuento = { quienPaga: "A_DESCONTAR", descontado: false, ...areaWhere };
  // Datos del conductor (art. 126-bis) sin mandar con el limite legal dentro de 7 dias o ya pasado.
  const whereDati = { datiEstado: "PENDIENTE", datiLimite: { lte: limit }, ...areaWhere };

  const [vencidasItems, porVencerItems, vencidasCount, porVencerCount, descuentoCount, descuentoTotal, datiItems, datiCount] =
    await Promise.all([
      findOpenMultasDueBefore(whereVencidas, ALERT_ITEMS_PER_GROUP),
      findOpenMultasDueBefore(wherePorVencer, ALERT_ITEMS_PER_GROUP),
      countMultas(whereVencidas),
      countMultas(wherePorVencer),
      privileged ? countMultas(whereDescuento) : Promise.resolve(0),
      privileged ? sumMultasCosto(whereDescuento) : Promise.resolve(0),
      privileged ? findDatiPendientesBefore(whereDati, ALERT_ITEMS_PER_GROUP) : Promise.resolve([]),
      privileged ? countMultas(whereDati) : Promise.resolve(0),
    ]);

  const toItem = (m) => ({
    id: m.id,
    numeroVerbale: m.numeroVerbale,
    targa: m.targa,
    costo: Number(m.costo),
    chofer: m.driver ? `${m.driver.nombre} ${m.driver.apellido}` : null,
    diasRestantes: dayDiff(today, dateOnlyToDay(m.fechaVencimiento)),
  });

  return {
    vencidas: { count: vencidasCount, items: vencidasItems.map(toItem) },
    porVencer: { count: porVencerCount, items: porVencerItems.map(toItem) },
    aDescontar: { count: descuentoCount, total: round2(descuentoTotal) },
    datiConducente: {
      count: datiCount,
      items: datiItems.map((m) => ({
        id: m.id,
        numeroVerbale: m.numeroVerbale,
        targa: m.targa,
        conductor: m.datiConductor ?? (m.driver ? `${m.driver.nombre} ${m.driver.apellido}` : null),
        diasRestantes: dayDiff(today, dateOnlyToDay(m.datiLimite)),
      })),
    },
  };
};

// La oficina envia la multa (con su PDF) al chofer: desde entonces la ve en su app y se le avisa. `enviar: false` la retira.
export const sendMultaToDriverForActor = async (actor, id, { enviar = true } = {}) => {
  assertPrivileged(actor);
  const multa = await findMultaById(id);
  if (!multa) throw new AppError("Multa no encontrada", 404);
  assertAccess(actor, multa);
  if (enviar) {
    if (!multa.driverId) throw new AppError("Asigna un chofer a la multa antes de enviarla", 400);
    if (!multa.multaKey) throw new AppError("Sube el PDF o la foto de la multa antes de enviarla", 400);
  }
  const updated = await updateMultaById(id, { enviadaChoferAt: enviar ? new Date() : null });
  if (enviar) {
    sendPushToUserIds([multa.driverId], {
      title: "Tienes una multa por revisar",
      body: `Verbale ${multa.numeroVerbale} (${multa.targa}). Ábrela en "Estilo de manejo" para verla.`,
      data: { type: "multa", multaId: id },
    }).catch((err) => console.error("No se pudo avisar de la multa al chofer:", err.message));
  }
  return toResponse(updated, romeDay());
};

// Las multas que la oficina le envio al propio chofer (lo unico que ve de sus multas), las mas nuevas primero.
export const listMyMultasForActor = async (actor) => {
  const today = romeDay();
  const rows = await findMultas({
    where: { driverId: actor.id, enviadaChoferAt: { not: null } },
    orderBy: [{ enviadaChoferAt: "desc" }, { id: "asc" }],
    skip: 0,
    take: 100,
  });
  return { items: await Promise.all(rows.map((m) => toChoferResponse(m, today))) };
};

// El chofer sube el comprobante de una multa que paga el mismo. No la deja pagada: queda "por
// confirmar" y se avisa a la oficina, que es quien la marca como pagada.
export const uploadMyComprobanteForActor = async (actor, id, file) => {
  const multa = await findMultaById(id);
  if (!multa) throw new AppError("Multa no encontrada", 404);
  if (canManageFinance(actor) || multa.driverId !== actor.id || !multa.enviadaChoferAt) {
    throw new AppError("No tienes permisos para realizar esta accion", 403);
  }
  if (multa.quienPaga !== "CHOFER_PAGO") {
    throw new AppError("Esta multa la paga la empresa: no hace falta subir comprobante", 400);
  }
  if (multa.pagado) throw new AppError("Esta multa ya figura como pagada", 400);
  if (!file) throw new AppError("Sube la foto o el PDF del comprobante", 400);

  const key = await uploadAttachment(id, "comprobante-chofer", file);
  try {
    const updated = await updateMultaById(id, { comprobanteChoferKey: key, comprobanteChoferAt: new Date() });
    if (multa.comprobanteChoferKey) await deleteObject(multa.comprobanteChoferKey).catch(() => {});
    findOfficeUserIdsForArea(multa.area)
      .then((ids) =>
        sendPushToUserIds(ids, {
          title: "Comprobante de multa por confirmar",
          body: `${actor.nombre} ${actor.apellido} subio el comprobante del verbale ${multa.numeroVerbale}.`,
          data: { type: "multa", multaId: id },
        })
      )
      .catch((err) => console.error("No se pudo avisar del comprobante de multa:", err.message));
    return toChoferResponse(updated, romeDay());
  } catch (err) {
    await deleteObject(key).catch(() => {});
    throw err;
  }
};
