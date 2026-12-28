import { randomInt, randomUUID } from "node:crypto";
import { prisma } from "../config/prisma.js";
import { env } from "../config/env.js";
import { SIN_ASIGNAR_CORREO, SIN_ASIGNAR_TARGA } from "../constants/sinAsignar.js";
import { assignGroup, findGroupMembers, isCompactable } from "../models/compactado.model.js";
import { findRecordById } from "../models/record.model.js";
import { AppError } from "../utils/AppError.js";
import { canAccessRecordArea } from "../utils/areaAccess.js";
import { faltaRetiro } from "../utils/retiro.js";
import { romeDay, romeLocalToDate } from "../utils/romeTime.js";
import { geocodeAddress } from "./geocoding.service.js";
import { sendPushToUserIds } from "./pushNotification.service.js";
import { sincronizzaSicuro } from "./collegamentoInvio.service.js";
import { requiereConfirmacionChofer } from "./record.service.js";
import { reabrirAvisos } from "./relevoCliente.service.js";
import { ensureCircuitSafe } from "./rutaEstimada.service.js";
import { nextContinuationCode } from "./traspaso.service.js";
import { anotarVehiculo, EVENTOS_VEHICULO, vehiculoActualDe } from "./vehiculoHistorial.service.js";

// Pase de paquete entre choferes, hecho por ellos mismos: quien lo tiene genera un codigo (QR, numero o aviso a un chofer elegido) y quien
// lo recibe lo confirma. Recien ahi se crea el segundo tramo (ver traspaso.service.js), sin limite de pases y sin aprobacion de la oficina.

const HORAS_VALIDEZ = 72;
const ABIERTOS = ["IN_SOSPESO", "IN_CONSEGNA", "RITIRATO"];
const DIA_MS = 24 * 60 * 60 * 1000;

const nombreDe = (p) => (p ? `${p.nombre} ${p.apellido}`.trim() : "otro chofer");
const chofer = (id) => prisma.user.findUnique({ where: { id }, select: { id: true, nombre: true, apellido: true, estado: true, cargo: true, vehiculoAsignadoId: true } });
// "pase" abre los pendientes del chofer; a la oficina se le manda "cambio-servicio", que abre el servicio.
// Un servicio ya terminado todavia se puede pasar unos dias: quien toco "Terminar servicio" sin haber entregado ni pasado el paquete.
export const DIAS_PARA_PASAR_TERMINADO = 3;
const terminadoHacePoco = (record) => record.estado === "CONSEGNATO" && Date.now() - new Date(record.fechaServicio).getTime() < DIAS_PARA_PASAR_TERMINADO * DIA_MS;
// Abierto y sin horas cargadas, o terminado hace poco (ahi las horas y la espera de quien lo paso quedan como estan).
const sigueTeniendolo = (record) => (ABIERTOS.includes(record.estado) && !record.horasEstado) || terminadoHacePoco(record);
const avisar = (ids, title, body, recordId, type = "pase") => sendPushToUserIds(ids, { title, body, data: { type, recordId } }).catch(() => {});

const estadoDe = (pase, ahora = new Date()) =>
  pase.confirmadoAt ? "RECIBIDO" : pase.canceladoAt ? "CANCELADO" : pase.expiraAt <= ahora ? "VENCIDO" : "ESPERANDO";

// Que el servicio lo pueda pasar ese chofer ahora mismo.
const assertSePuedePasar = (record, deId) => {
  if (!record) throw new AppError("Ese servicio ya no existe", 404);
  if (record.driverId !== deId) throw new AppError("Ese paquete ya no lo tiene ese chofer", 409);
  if (!sigueTeniendolo(record)) throw new AppError("Ese servicio ya está cerrado", 409);
  if (record.continuaciones?.length) throw new AppError("Ese paquete ya se pasó a otro chofer", 409);
  if (requiereConfirmacionChofer(record)) throw new AppError("Primero hay que aceptar el servicio", 409);
  // Para pasarlo hay que tenerlo: el retiro va primero.
  if (faltaRetiro(record)) throw new AppError("Primero hay que confirmar el retiro con la foto de la bolla", 409);
  if (record.servicioOrigenId && !record.traspasoHora) throw new AppError("Primero hay que confirmar que se recibió el paquete", 409);
};

export const choferesParaPase = (actor) =>
  prisma.user.findMany({
    where: { estado: "ACTIVO", cargo: "CHOFER", id: { not: actor.id }, correoElectronico: { not: SIN_ASIGNAR_CORREO } },
    select: { id: true, nombre: true, apellido: true },
    orderBy: [{ nombre: "asc" }, { apellido: "asc" }],
  });

// Direccion de donde esta el celular, para proponerla como lugar del pase.
export const lugarDesdeGps = async ({ lat, lng }) => {
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("latlng", `${lat},${lng}`);
  url.searchParams.set("language", "it");
  url.searchParams.set("key", env.GOOGLE_MAPS_API_KEY);
  const data = await fetch(url, { signal: AbortSignal.timeout(8000) })
    .then((r) => r.json())
    .catch(() => null);
  return { lugar: data?.results?.[0]?.formatted_address ?? `${lat.toFixed(5)}, ${lng.toFixed(5)}` };
};

const nuevoCodigo = async () => {
  for (;;) {
    const codigo = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const enUso = await prisma.pasePaquete.findFirst({
      where: { codigo, confirmadoAt: null, canceladoAt: null, expiraAt: { gt: new Date() } },
      select: { id: true },
    });
    if (!enUso) return codigo;
  }
};

export const crearPase = async (actor, { recordId, paraId, lugar }) => {
  const record = await findRecordById(recordId);
  assertSePuedePasar(record, actor.id);
  if (paraId) {
    const para = await chofer(paraId);
    if (!para || para.estado !== "ACTIVO" || para.id === actor.id) throw new AppError("Elige un chofer activo distinto de ti", 400);
  }
  // Un solo codigo vivo por servicio: el nuevo reemplaza al anterior.
  await prisma.pasePaquete.updateMany({ where: { recordId, confirmadoAt: null, canceladoAt: null }, data: { canceladoAt: new Date() } });
  const pase = await prisma.pasePaquete.create({
    data: { recordId, deId: actor.id, paraId: paraId ?? null, codigo: await nuevoCodigo(), lugar, expiraAt: new Date(Date.now() + HORAS_VALIDEZ * 60 * 60 * 1000) },
  });
  if (paraId) await avisar([paraId], "Te quieren pasar un paquete", `${nombreDe(await chofer(actor.id))}: ${record.codigo} en ${lugar}. Ábrelo para confirmar.`, recordId);
  return { id: pase.id, codigo: pase.codigo, lugar: pase.lugar, expiraAt: pase.expiraAt, estado: "ESPERANDO" };
};

// El codigo que sigue valiendo para un servicio, para volver a mostrarlo (cerrar la pantalla no lo anula).
export const paseVigente = async (actor, recordId) => {
  const pase = await prisma.pasePaquete.findFirst({
    where: { recordId, deId: actor.id, confirmadoAt: null, canceladoAt: null, expiraAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  return pase ? { id: pase.id, codigo: pase.codigo, lugar: pase.lugar, expiraAt: pase.expiraAt, estado: "ESPERANDO" } : null;
};

export const estadoDelPase = async (actor, id) => {
  const pase = await prisma.pasePaquete.findUnique({ where: { id } });
  if (!pase || pase.deId !== actor.id) throw new AppError("Ese pase no existe", 404);
  return { id: pase.id, estado: estadoDe(pase), recibidoPor: pase.recibidoPorId ? nombreDe(await chofer(pase.recibidoPorId)) : null };
};

export const cancelarPase = async (actor, id) => {
  const { count } = await prisma.pasePaquete.updateMany({ where: { id, deId: actor.id, confirmadoAt: null, canceladoAt: null }, data: { canceladoAt: new Date() } });
  if (!count) throw new AppError("Ese pase ya se recibió o se canceló", 409);
};

// Los paquetes que otro chofer me quiere pasar (me eligio en la lista) y todavia no confirme.
export const pasesParaMi = async (actor) => {
  const pases = await prisma.pasePaquete.findMany({
    where: { paraId: actor.id, confirmadoAt: null, canceladoAt: null, expiraAt: { gt: new Date() } },
    include: { record: { select: { codigo: true, destinazione: true, estado: true, driverId: true, horasEstado: true, fechaServicio: true } } },
    orderBy: { createdAt: "desc" },
  });
  return Promise.all(
    pases
      .filter((p) => p.record.driverId === p.deId && sigueTeniendolo(p.record))
      .map(async (p) => ({ id: p.id, codigo: p.record.codigo, destinazione: p.record.destinazione, lugar: p.lugar, de: nombreDe(await chofer(p.deId)), createdAt: p.createdAt }))
  );
};

// El pase que se esta por recibir, por su codigo (QR o numero) o por su id (cuando me eligieron).
const buscarPase = async (actor, { id, codigo }) => {
  const pase = id
    ? await prisma.pasePaquete.findUnique({ where: { id } })
    : await prisma.pasePaquete.findFirst({ where: { codigo, confirmadoAt: null, canceladoAt: null, expiraAt: { gt: new Date() } } });
  if (!pase || estadoDe(pase) !== "ESPERANDO") throw new AppError("Ese código no vale: ya se usó, se canceló o venció", 404);
  if (pase.deId === actor.id) throw new AppError("Ese paquete lo estás pasando tú", 409);
  // Por id solo entra el elegido; con el codigo en la mano, cualquiera si no se eligio a nadie.
  if (pase.paraId ? pase.paraId !== actor.id : Boolean(id)) throw new AppError("Ese paquete es para otro chofer", 403);
  const record = await findRecordById(pase.recordId);
  assertSePuedePasar(record, pase.deId);
  return { pase, record };
};

// Mis otras entregas del dia de las que puedo venir: se juntan con la recibida en un viaje compacto (abiertas o entregadas sin horas).
const entregasPrevias = async (actor, record, hora) => {
  const dia = romeLocalToDate(romeDay(hora), "00:00");
  const rows = await prisma.record.findMany({
    where: { driverId: actor.id, id: { not: record.id }, fechaServicio: { gte: dia, lt: new Date(dia.getTime() + DIA_MS) } },
    select: {
      id: true, codigo: true, destinazione: true, estado: true, horasEstado: true, anuladoAt: true, compactadoId: true, compactadoOrden: true,
      vehicleId: true, aceptacionChofer: true, eta: true, vehicle: { select: { targa: true } },
    },
    orderBy: { eta: "desc" },
  });
  const previas = [];
  const grupos = new Set();
  for (const r of rows) {
    if (!isCompactable(r) || r.estado === "ANNULLATO" || ["PENDIENTE", "VEHICULO_PENDIENTE"].includes(r.aceptacionChofer)) continue;
    if (!r.vehicle || r.vehicle.targa === SIN_ASIGNAR_TARGA) continue;
    if (r.compactadoId) {
      if (grupos.has(r.compactadoId)) continue;
      grupos.add(r.compactadoId);
      // Con las horas del viaje ya cargadas no se le puede sumar nada.
      if ((await findGroupMembers(r.compactadoId)).some((m) => m.horasEstado)) continue;
    }
    previas.push(r);
  }
  return previas;
};

export const consultarPase = async (actor, ref) => {
  const { pase, record } = await buscarPase(actor, ref);
  const previas = await entregasPrevias(actor, record, new Date());
  return {
    id: pase.id,
    servicio: { codigo: record.codigo, destinazione: record.destinazione, eta: record.etaPendiente ? null : record.eta },
    de: nombreDe(await chofer(pase.deId)),
    lugar: pase.lugar,
    previas: previas.map((r) => ({ recordId: r.id, codigo: r.codigo, destinazione: r.destinazione })),
  };
};

const avisarOficina = async (record, texto) => {
  const oficina = await prisma.user.findMany({ where: { estado: "ACTIVO", cargo: { in: ["OWNER", "ADMIN"] } } });
  const ids = oficina.filter((u) => u.cargo === "OWNER" || canAccessRecordArea(u, record)).map((u) => u.id);
  await avisar(ids, "Paquete pasado entre choferes", texto, record.id, "cambio-servicio");
};

export const recibirPase = async (actor, { id, codigo, desde, desdeRecordId, desdeTexto, lugar, hora }) => {
  const { pase, record } = await buscarPase(actor, { id, codigo });
  const receptor = await chofer(actor.id);
  const ahora = new Date();
  const recibidoAt = hora ?? ahora;
  if (recibidoAt.getTime() > ahora.getTime() + 5 * 60 * 1000) throw new AppError("La hora en que lo recibiste no puede ser futura", 400);
  if (recibidoAt < record.createdAt && romeDay(recibidoAt) < romeDay(record.createdAt)) throw new AppError("La fecha es anterior al servicio", 400);

  // Los lugares escritos tienen que ubicarse en el mapa: con ellos se calculan los km.
  const donde = (lugar ?? "").trim() || pase.lugar;
  await geocodeAddress(donde);
  if (desde === "OTRO") await geocodeAddress(desdeTexto);
  const previa = desde === "ENTREGA" ? (await entregasPrevias(actor, record, recibidoAt)).find((r) => r.id === desdeRecordId) : null;
  if (desde === "ENTREGA" && !previa) throw new AppError("Esa entrega ya no se puede juntar con esta: elige otra opción", 409);

  const vehicleId = previa?.vehicleId ?? (await vehiculoActualDe(actor.id))?.id ?? receptor.vehiculoAsignadoId ?? record.vehicleId;
  const nuevoCodigoServicio = await nextContinuationCode(record.codigo);

  const nuevo = await prisma.$transaction(async (tx) => {
    // Si dos confirman a la vez, gana el primero.
    const { count } = await tx.pasePaquete.updateMany({ where: { id: pase.id, confirmadoAt: null, canceladoAt: null }, data: { confirmadoAt: ahora, recibidoPorId: actor.id } });
    if (!count) throw new AppError("Ese paquete ya lo recibió otro chofer", 409);
    return tx.record.create({
      data: {
        codigo: nuevoCodigoServicio,
        servicioOrigenId: record.id,
        traspasoLugar: donde,
        traspasoDesde: desde === "OTRO" ? desdeTexto.trim() : desde,
        traspasoHora: recibidoAt,
        driverId: actor.id,
        vehicleId,
        clientId: record.clientId,
        // Ya lo tiene encima: aceptado, retirado y en camino.
        aceptacionChofer: "CONFIRMADA",
        aceptadoChoferAt: ahora,
        estado: "IN_CONSEGNA",
        fechaServicio: recibidoAt,
        fechaRetiro: recibidoAt,
        retiroPaqueteAt: recibidoAt,
        retiroConfirmadoAt: recibidoAt,
        eta: record.eta,
        etaPendiente: record.etaPendiente,
        descripcion: record.descripcion,
        destinazione: record.destinazione,
        ciudad: record.ciudad,
        aplicativo: record.aplicativo,
        shipment: record.shipment,
        orderNumero: record.orderNumero,
        tipoPedido: record.tipoPedido,
        spedizzione: record.spedizzione,
        extrasPiazzaZona: record.extrasPiazzaZona,
        salidaDireccion: record.salidaDireccion,
        salidaLat: record.salidaLat,
        salidaLng: record.salidaLng,
        stops: { create: (record.stops ?? []).map((s) => ({ orden: s.orden, direccion: s.direccion, lat: s.lat, lng: s.lng, geocodedAt: s.geocodedAt })) },
      },
      include: { vehicle: { select: { targa: true, modelo: true } } },
    });
  });

  if (previa) {
    if (previa.compactadoId) {
      const orden = Math.max(...(await findGroupMembers(previa.compactadoId)).map((m) => m.compactadoOrden ?? 0)) + 1;
      await assignGroup(previa.compactadoId, [{ id: nuevo.id, orden }]);
    } else {
      await assignGroup(randomUUID(), [{ id: previa.id, orden: 1 }, { id: nuevo.id, orden: 2 }]);
    }
  }
  await anotarVehiculo({ recordId: nuevo.id, evento: EVENTOS_VEHICULO.RETIRO, vehiculo: nuevo.vehicle, driver: receptor });

  // En segundo plano: los km de los dos y los avisos.
  void (async () => {
    await ensureCircuitSafe(record.id, { force: true });
    await ensureCircuitSafe(nuevo.id, { force: true });
  })();
  // Si ya se habia dado por entregado, al cliente se le vuelve a avisar cuando entregue quien lo lleva ahora.
  if (record.estado === "CONSEGNATO") await reabrirAvisos(record.id);
  // App conectada: ya se ven la targa y el chofer de quien lo lleva ahora.
  void sincronizzaSicuro({ recordId: record.id });
  const de = await chofer(pase.deId);
  void avisar([pase.deId], "Paquete entregado", `${nombreDe(receptor)} ya tiene ${record.codigo}.`, record.id);
  void avisarOficina(record, `${record.codigo}: ${nombreDe(de)} → ${nombreDe(receptor)} en ${donde}.`);
  return { recordId: nuevo.id, codigo: nuevo.codigo };
};
