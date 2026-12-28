import { SIN_ASIGNAR_CORREO } from "../constants/sinAsignar.js";
import { prisma } from "../config/prisma.js";
import { CLIENTE_RETRASO_MAX_MIN } from "../constants/clientes.js";
import { env } from "../config/env.js";
import { AppError } from "../utils/AppError.js";
import { recordAreaWhere } from "../utils/areaAccess.js";
import { esTargaVisible, sinVehiculoOculto, targaParaCliente, targasVisiblesDe } from "../utils/visibilidadCliente.js";
import { cachedResponse } from "../utils/responseCache.js";
import { romeDay } from "../utils/romeTime.js";
import { calculateRoute } from "./routing.service.js";
import { getSeguimiento, RETRASO_AVISO_MIN } from "./seguimiento.service.js";
import { getSignedUrlForKey } from "./storage.service.js";
import { listVehicleLivePositionsForActor } from "./vehicle.service.js";
import { aVistaCliente, comoServicioOriginal, MARCA_DE_PASE, SIN_PASADOS, SIN_TRAMOS_DE_PASE } from "./relevoCliente.service.js";
import { getDisponibilidadForActor } from "./disponibilidad.service.js";
import { esMedtronic } from "../utils/aortic.js";

// Un servicio directo que la oficina todavia no asigno lleva las fichas internas "Sin asignar": el cliente lo ve sin chofer ni targa.
const choferVisible = (driver) => Boolean(driver) && driver.correoElectronico !== SIN_ASIGNAR_CORREO;

// La targa y la posicion de un vehiculo solo se ven si la oficina lo marco para ese usuario (utils/visibilidadCliente.js).
// Lo que ve un usuario CLIENTE: solo lectura y SIEMPRE los servicios de su alcance: los de su empresa (User.clienteId) y/o los de las
// spedizioni (areas de servicio) que el Admin le marco (User.clienteAreas). Ve todos los servicios de ese alcance, no uno solo.
//  - Del chofer solo se ve la targa del vehiculo: nunca su telefono. Su nombre y el Milano/Roma asignado (aplicativo) se ven en el historial de
//    servicios. En el seguimiento (lista de servicios en camino y programados) el nombre se ve solo si el usuario tiene el modulo CHOFER; el mapa
//    y la disponibilidad siguen sin nombres.
//  - No se devuelve la ruta del viaje ni las paradas de otros clientes: una furgoneta lleva paquetes de varios clientes.
//  - La posicion de la furgoneta se muestra solo mientras el servicio de ese cliente esta en camino; en cuanto llega o se
//    entrega deja de verse, para no seguirla durante el reparto de los demas.
// Cada ruta exige ademas el modulo correspondiente (User.clienteModulos, ver constants/clientes.js).

const DAY_MS = 24 * 60 * 60 * 1000;
const SEGUIMIENTO_TTL_MS = 25 * 1000;
const FOTO_TIPOS = ["BOLLA", "FOTO_ENTREGA"];

export const requireModulo = (user, ...modulos) => {
  if (!user.clienteId && !user.clienteAreas?.length) throw new AppError("Il tuo utente non ha azienda né spedizioni assegnate", 403);
  if (!modulos.some((m) => user.clienteModulos?.includes(m))) throw new AppError("Non hai accesso a questa sezione", 403);
};

// Filtro de servicios (Record) del alcance del cliente: su empresa y/o sus spedizioni.
export const clienteScopeWhere = (user) => {
  const conds = [];
  if (user.clienteId) conds.push({ clientId: user.clienteId });
  if (user.clienteAreas?.length) conds.push(recordAreaWhere({ cargo: "ADMIN", areasPermitidas: user.clienteAreas }));
  return conds.length === 1 ? conds[0] : { OR: conds };
};

// Un servicio del seguimiento (con clienteId y tipo = su spedizione) esta dentro del alcance del cliente.
// Servicios de seguimiento que se le muestran al cliente: se dejan fuera los que llevan mas de 12 h de retraso (probablemente olvidados).
export const esVisibleParaCliente = (s) => (s.retrasoMin ?? 0) <= CLIENTE_RETRASO_MAX_MIN;

const enAlcance = (user, s) => (user.clienteId && s.clienteId === user.clienteId) || Boolean(user.clienteAreas?.includes(s.tipo));

export const getClienteMe = (user) => ({
  usuario: { id: user.id, nombre: user.nombre, apellido: user.apellido },
  cliente: user.cliente ? { id: user.cliente.id, nombre: user.cliente.nombre } : null,
  spedizioni: user.clienteAreas ?? [],
  modulos: user.clienteModulos ?? [],
  contactoWhatsapp: env.CLIENTE_CONTACTO_WHATSAPP.replace(/\D/g, "") || null,
});

const ESTADO_LABEL = {
  IN_SOSPESO: "Programado",
  IN_CONSEGNA: "En camino",
  RITIRATO: "En camino",
  CONSEGNATO: "Entregado",
  RISCHEDULATO: "Reprogramado",
  ANNULLATO: "Anulado",
};

// Una sola lectura de todos los viajes en camino para todos los clientes que miran a la vez (el calculo de GPS es pesado).
// Lectura compartida del seguimiento (misma cache para el portal del cliente y para las apps conectadas).
export const allSeguimiento = () =>
  cachedResponse(
    "cliente-seguimiento",
    SEGUIMIENTO_TTL_MS,
    // Un paquete pasado entre choferes se ve como un solo servicio (el original), donde va quien lo lleva.
    async () => {
      const seguimiento = await getSeguimiento({ cargo: "OWNER" });
      return { ...seguimiento, servicios: await comoServicioOriginal(seguimiento.servicios) };
    },
    { small: true }
  );

// Mapa "En Vivo": la posicion de los vehiculos visibles en el Mapa de la oficina Y marcados para este usuario, solo con lo que hace falta para
// dibujarlos: targa, posicion, movimiento y hora. Sin chofer, servicio ni cliente: una furgoneta lleva paquetes de varios clientes. Una sola
// lectura compartida entre todos los que miran a la vez (cada una consulta al GPS).
const EN_VIVO_TTL_MS = 20 * 1000;

export const getEnVivoCliente = async (user) => {
  requireModulo(user, "EN_VIVO");
  const positions = await cachedResponse("cliente-en-vivo", EN_VIVO_TTL_MS, () => listVehicleLivePositionsForActor(), { small: true });
  const visibles = await targasVisiblesDe(user.clienteVehiculos);
  return {
    generadoAt: new Date().toISOString(),
    vehiculos: positions.filter((p) => esTargaVisible(p.targa, visibles)).map((p) => ({
      targa: p.targa,
      lat: p.lat,
      lng: p.lng,
      speed: p.speed ?? null,
      speedUnit: p.speedUnit ?? null,
      ignition: p.ignition ?? null,
      direction: p.direction ?? null,
      updatedAt: p.updatedAt ?? null,
    })),
  };
};

// Disponibilitá: que vehiculos y que choferes estan libres cada dia, SIN motivos: del chofer se ve el nombre y los dias en que no esta disponible, pero no
// por que (ni si esta enfermo, de vacaciones, de permiso o con un servicio); del vehiculo, la targa y los dias en que no esta disponible (por un servicio, de
// cualquier cliente, o por mantenimiento). Los mismos vehiculos que ve el cliente en el mapa En Vivo. Una lectura compartida por rango de fechas (cada una
// consulta la base).
const DISPONIBILIDAD_TTL_MS = 60 * 1000;

export const getDisponibilidadCliente = async (user, { desde, hasta } = {}) => {
  requireModulo(user, "DISPONIBILIDAD");
  const full = await cachedResponse(
    `cliente-disponibilidad:${desde ?? ""}:${hasta ?? ""}`,
    DISPONIBILIDAD_TTL_MS,
    () => getDisponibilidadForActor({ cargo: "OWNER" }, { desde, hasta }),
    { small: true }
  );
  // Un permiso todavia en revision no saca al chofer de la lista de libres (igual que en la oficina).
  const libres = Object.fromEntries(
    full.dias.map((day) => [day, full.choferes.filter((c) => (c.dias[day] ?? []).every((i) => i.pendiente)).length])
  );
  const visibles = await targasVisiblesDe(user.clienteVehiculos);
  return {
    desde: full.desde,
    hasta: full.hasta,
    hoy: full.hoy,
    dias: full.dias,
    vehiculos: full.vehiculos
      .filter((v) => v.visible && esTargaVisible(v.nombre, visibles))
      .map((v) => ({ targa: v.nombre, ocupados: full.dias.filter((day) => (v.dias[day] ?? []).length > 0) })),
    choferes: {
      total: full.choferes.length,
      libres,
      // Un permiso todavia en revision no cuenta como no disponible (igual que arriba).
      lista: full.choferes.map((c) => ({ nombre: c.nombre, ocupados: full.dias.filter((day) => (c.dias[day] ?? []).some((i) => !i.pendiente)) })),
    },
  };
};

export const toClienteServicio = (s, { conMapa, conChofer = false }) => {
  const llego = Boolean(s.llego);
  const retrasoMin = Math.max(0, s.retrasoMin ?? 0);
  const conPosicion = conMapa && !llego && s.gps && s.gps.fuente !== "SIMULADO";
  return {
    id: s.id,
    codigo: s.codigo,
    targa: s.vehiculo ?? null,
    // Servicio critico: Medtronic AORTIC (los Medtronic "scheduled" no lo son necesariamente). El mapa y la tarjeta le ponen una alerta. Solo el
    // indicador, no el nombre del cliente final.
    critico: esMedtronic(s.cliente) && Boolean(s.aortic),
    // Solo el nombre (nunca el telefono ni el id) y solo con el modulo CHOFER.
    chofer: conChofer ? s.chofer?.nombre ?? null : undefined,
    destino: s.destino,
    destinoCoords: conMapa ? s.destinoCoords ?? null : null,
    etaPlan: s.etaPlan,
    llegadaEstimada: llego ? null : s.llegadaEstimada,
    minutosRestantes: llego ? null : s.minutosRestantes,
    retrasoMin,
    estado: llego ? "LLEGO" : retrasoMin >= RETRASO_AVISO_MIN ? "CON_RETRASO" : "EN_CAMINO",
    llegoAt: llego ? s.llegoAt : null,
    posicion: conPosicion
      ? { lat: s.gps.lat, lng: s.gps.lng, rumbo: s.gps.rumbo ?? null, actualizada: s.gps.actualizada }
      : null,
    sinSenal: !llego && !conPosicion && Boolean(s.sinGps),
  };
};

// Servicios en camino de la empresa del usuario (con su posicion si tiene el mapa) y los que estan programados para hoy.
export const getSeguimientoCliente = async (user) => {
  requireModulo(user, "MAPA", "LISTA");
  const conMapa = user.clienteModulos.includes("MAPA");
  const conChofer = user.clienteModulos.includes("CHOFER");
  const { servicios, generadoAt } = await allSeguimiento();
  const visibles = await targasVisiblesDe(user.clienteVehiculos);
  const enCamino = servicios.filter((s) => enAlcance(user, s) && esVisibleParaCliente(s)).map((s) => toClienteServicio(sinVehiculoOculto(s, visibles), { conMapa, conChofer }));

  const now = Date.now();
  const programados = await prisma.record.findMany({
    where: {
      AND: [clienteScopeWhere(user), SIN_TRAMOS_DE_PASE, SIN_PASADOS, { estado: "IN_SOSPESO", etaPendiente: false, eta: { gte: new Date(now - 3 * 60 * 60 * 1000), lte: new Date(now + DAY_MS) } }],
    },
    select: {
      id: true,
      codigo: true,
      eta: true,
      destinazione: true,
      vehicle: { select: { targa: true } },
      ...(conChofer ? { driver: { select: { nombre: true, apellido: true, correoElectronico: true } } } : {}),
    },
    orderBy: { eta: "asc" },
    take: 50,
  });

  return {
    generadoAt,
    enCamino,
    programados: programados.map((r) => ({
      id: r.id,
      codigo: r.codigo,
      targa: targaParaCliente(r.vehicle, visibles),
      chofer: conChofer ? (choferVisible(r.driver) ? `${r.driver.nombre} ${r.driver.apellido}`.trim() : null) : undefined,
      destino: r.destinazione,
      etaPlan: r.eta.toISOString(),
    })),
  };
};

const monthOrCurrent = (month) => month ?? romeDay().slice(0, 7);

// Servicios del mes de la empresa: el historial y la base del Excel.
export const listServiciosCliente = async (user, { month } = {}) => {
  const m = monthOrCurrent(month);
  const first = new Date(`${m}-01T00:00:00.000Z`);
  const from = new Date(first.getTime() - DAY_MS);
  const to = new Date(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1)).getTime() + DAY_MS);
  const originales = await prisma.record.findMany({
    where: { AND: [clienteScopeWhere(user), SIN_TRAMOS_DE_PASE, { fechaServicio: { gte: from, lt: to } }] },
    select: {
      id: true,
      codigo: true,
      estado: true,
      fechaServicio: true,
      eta: true,
      etaPendiente: true,
      llegadaGpsAt: true,
      destinazione: true,
      aplicativo: true,
      // Para la hoja tipo Excel del historial (DHL Milano): numeros del pedido, tipo, cliente final, ciudad y los km que dio el cliente (solo ida).
      shipment: true,
      orderNumero: true,
      tipoPedido: true,
      ciudad: true,
      kilometros: true,
      spedizzione: true,
      extrasPiazzaZona: true,
      client: { select: { nombre: true } },
      vehicle: { select: { targa: true } },
      driver: { select: { nombre: true, apellido: true, correoElectronico: true } },
      stops: { orderBy: { orden: "asc" }, select: { direccion: true } },
      files: { where: { tipoArchivo: { in: FOTO_TIPOS } }, select: { id: true, tipoArchivo: true } },
      ...MARCA_DE_PASE,
    },
    orderBy: { fechaServicio: "desc" },
    take: 1500,
  });
  const rows = await aVistaCliente(originales, {
    llegadaGpsAt: true,
    vehicle: { select: { targa: true } },
    driver: { select: { nombre: true, apellido: true, correoElectronico: true } },
    files: { where: { tipoArchivo: { in: FOTO_TIPOS } }, select: { id: true, tipoArchivo: true } },
  });
  const verFotos = user.clienteModulos.includes("FOTOS");
  const visibles = await targasVisiblesDe(user.clienteVehiculos);
  return {
    month: m,
    servicios: rows
      .filter((r) => romeDay(r.fechaServicio).startsWith(m))
      .map((r) => ({
        id: r.id,
        codigo: r.codigo,
        fecha: r.fechaServicio.toISOString(),
        estado: r.estado,
        estadoLabel: ESTADO_LABEL[r.estado] ?? r.estado,
        targa: targaParaCliente(r.vehicle, visibles),
        chofer: choferVisible(r.driver) ? `${r.driver.nombre} ${r.driver.apellido}`.trim() : null,
        aplicativo: r.aplicativo ?? null,
        shipment: r.shipment ?? null,
        orderNumero: r.orderNumero ?? null,
        tipoPedido: r.tipoPedido ?? null,
        cliente: r.client?.nombre ?? null,
        ciudad: r.ciudad ?? null,
        km: r.kilometros ?? null,
        spedizzione: r.spedizzione ?? null,
        zona: r.extrasPiazzaZona ?? null,
        destino: r.stops.at(-1)?.direccion ?? r.destinazione,
        etaPlan: r.etaPendiente ? null : r.eta.toISOString(),
        llegoAt: r.llegadaGpsAt ? r.llegadaGpsAt.toISOString() : null,
        puntualidadMin: r.llegadaGpsAt && !r.etaPendiente ? Math.round((r.llegadaGpsAt.getTime() - r.eta.getTime()) / 60000) : null,
        fotos: verFotos ? r.files.length : 0,
        // La bolla es la foto del retiro; la foto de entrega, la de la consegna.
        fotosRetiro: verFotos ? r.files.filter((f) => f.tipoArchivo === "BOLLA").length : 0,
        fotosEntrega: verFotos ? r.files.filter((f) => f.tipoArchivo === "FOTO_ENTREGA").length : 0,
      })),
  };
};

// Un cambio de targa solo nombra los vehiculos visibles; si ninguno lo es, el cambio no se muestra.
const ocultaTargaDeCambio = (cambio, visibles) => {
  if (cambio.campo !== "targa") return cambio;
  const anterior = esTargaVisible(cambio.anterior, visibles) ? cambio.anterior : null;
  const nuevo = esTargaVisible(cambio.nuevo, visibles) ? cambio.nuevo : null;
  return anterior || nuevo ? { ...cambio, anterior, nuevo } : null;
};

// Cambios de un servicio de la empresa (de la oficina y de la propia empresa), del mas reciente al mas viejo. Incluye lo que se edito mientras era una solicitud.
export const getCambiosCliente = async (user, recordId) => {
  requireModulo(user, "REGISTRO", "HISTORIAL");
  const record = await prisma.record.findFirst({ where: { AND: [{ id: recordId }, clienteScopeWhere(user)] }, select: { id: true, solicitud: { select: { id: true } } } });
  if (!record) throw new AppError("Servizio non trovato", 404);
  const filas = await prisma.cambioServicio.findMany({
    where: { OR: [{ recordId: record.id }, ...(record.solicitud ? [{ solicitudId: record.solicitud.id }] : [])] },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, campo: true, anterior: true, nuevo: true, editorNombre: true, createdAt: true },
  });
  const visibles = await targasVisiblesDe(user.clienteVehiculos);
  return { cambios: filas.map((f) => ocultaTargaDeCambio(f, visibles)).filter(Boolean).map((f) => ({ id: f.id, campo: f.campo, anterior: f.anterior, nuevo: f.nuevo, editor: f.editorNombre, fecha: f.createdAt.toISOString() })) };
};

// Actividad reciente de los servicios del cliente (Dashboard): servicios nuevos, entregas y cambios (de la oficina o de la propia empresa) de los ultimos 14 dias,
// lo ultimo primero. Sin nombres de personas: del cambio solo se dice quien lo hizo en general ("Ufficio" o el nombre de la empresa).
const ACTIVIDAD_DIAS = 14;
const ACTIVIDAD_MAX = 15;
export const getActividadCliente = async (user) => {
  requireModulo(user, "DASHBOARD");
  const desde = new Date(Date.now() - ACTIVIDAD_DIAS * DAY_MS);
  const scope = clienteScopeWhere(user);
  const SELECT = { id: true, codigo: true, shipment: true, spedizzione: true, extrasPiazzaZona: true, client: { select: { nombre: true } } };
  const [nuevos, cerrados, cambiosRecientes] = await Promise.all([
    prisma.record.findMany({ where: { AND: [scope, SIN_TRAMOS_DE_PASE, { createdAt: { gte: desde } }] }, select: { ...SELECT, createdAt: true }, orderBy: { createdAt: "desc" }, take: ACTIVIDAD_MAX }),
    prisma.record.findMany({ where: { AND: [scope, { estado: "CONSEGNATO" }, { updatedAt: { gte: desde } }] }, select: { ...SELECT, updatedAt: true }, orderBy: { updatedAt: "desc" }, take: ACTIVIDAD_MAX }),
    prisma.cambioServicio.findMany({ where: { createdAt: { gte: desde }, recordId: { not: null } }, orderBy: { createdAt: "desc" }, take: 100 }),
  ]);
  // Un paquete pasado cuenta como entregado cuando entrega el ultimo chofer, y con el codigo del servicio original.
  const entregados = await comoServicioOriginal(cerrados);
  // Los cambios no tienen relacion con el servicio: se queda con los de servicios que estan en el alcance del cliente.
  const idsCambios = [...new Set(cambiosRecientes.map((c) => c.recordId))];
  const deAlcance = idsCambios.length ? await prisma.record.findMany({ where: { AND: [scope, SIN_TRAMOS_DE_PASE, { id: { in: idsCambios } }] }, select: SELECT }) : [];
  const porId = new Map(deAlcance.map((r) => [r.id, r]));
  const visibles = await targasVisiblesDe(user.clienteVehiculos);

  const base = (r) => ({ recordId: r.id, codigo: r.shipment || r.codigo, cliente: r.client?.nombre ?? null, spedizzione: r.spedizzione ?? null, zona: r.extrasPiazzaZona ?? null });
  const eventos = [
    ...nuevos.map((r) => ({ tipo: "NUEVO", ...base(r), fecha: r.createdAt.toISOString() })),
    ...entregados.map((r) => ({ tipo: "CONSEGNADO", ...base(r), fecha: r.updatedAt.toISOString() })),
    ...cambiosRecientes
      .filter((c) => porId.has(c.recordId))
      .map((c) => ocultaTargaDeCambio(c, visibles))
      .filter(Boolean)
      .map((c) => {
        const ocultar = c.campo === "chofer" && !user.clienteModulos?.includes("CHOFER");
        return { tipo: "CAMBIO", ...base(porId.get(c.recordId)), campo: c.campo, anterior: ocultar ? null : c.anterior, nuevo: ocultar ? null : c.nuevo, editor: c.editorNombre, fecha: c.createdAt.toISOString() };
      }),
  ];
  return { eventos: eventos.sort((a, b) => b.fecha.localeCompare(a.fecha)).slice(0, ACTIVIDAD_MAX) };
};

// Fotos de entrega y bolla de un servicio de la empresa (URL firmada, valida un rato).
export const getFotosCliente = async (user, recordId) => {
  const archivos = { where: { tipoArchivo: { in: FOTO_TIPOS } }, orderBy: { createdAt: "asc" }, select: { id: true, archivoKey: true, tipoArchivo: true } };
  const encontrado = await prisma.record.findFirst({
    where: { AND: [{ id: recordId }, clienteScopeWhere(user)] },
    select: { id: true, estado: true, files: archivos, ...MARCA_DE_PASE },
  });
  if (!encontrado) throw new AppError("Servizio non trovato", 404);
  const [record] = await aVistaCliente([encontrado], { files: archivos });
  const fotos = await Promise.all(
    record.files.map(async (f) => ({
      id: f.id,
      tipo: f.tipoArchivo === "BOLLA" ? "Bolla" : "Foto de entrega",
      codigo: f.tipoArchivo,
      url: await getSignedUrlForKey(f.archivoKey),
      esPdf: f.archivoKey.toLowerCase().endsWith(".pdf"),
    }))
  );
  return { fotos };
};

const RUTA_TTL_MS = 30 * 1000;

// Recorrido que le falta a la furgoneta hasta la parada de ESTE cliente, para dibujarlo en el mapa al elegir un servicio. Es la ruta por
// carretera entre la posicion actual y su parada, y nada mas: no pasa por las paradas de otros clientes ni sale de la ruta del viaje.
// Si el servidor de rutas no responde, se devuelve una linea recta (aproximada: true) para que igual se vea hacia donde va.
// Se calcula una vez cada 30 segundos y por posicion (el servidor publico de rutas no debe recibir una consulta por cada cliente que mira).
export const getRutaCliente = async (user, id) => {
  requireModulo(user, "MAPA");
  const { servicios } = await allSeguimiento();
  const s = servicios.find((x) => x.id === id && enAlcance(user, x) && esVisibleParaCliente(x));
  if (!s) throw new AppError("Servizio non trovato", 404);
  // De un vehiculo no visible no hay posicion, asi que tampoco recorrido.
  return rutaParaServicio(sinVehiculoOculto(s, await targasVisiblesDe(user.clienteVehiculos)));
};

// s: un servicio del seguimiento (con su gps y las coordenadas de su parada final).
export const rutaParaServicio = async (s) => {
  if (s.llego || !s.gps || s.gps.fuente === "SIMULADO" || !s.destinoCoords) return { ruta: null };

  const origen = { lat: s.gps.lat, lng: s.gps.lng };
  const destino = s.destinoCoords;
  const key = `cliente-ruta:${s.id}:${origen.lat.toFixed(3)},${origen.lng.toFixed(3)}`;
  return cachedResponse(
    key,
    RUTA_TTL_MS,
    async () => {
      const route = await calculateRoute([origen, destino]);
      if (route?.geometria?.coordinates?.length) {
        return { ruta: { geometria: route.geometria, distanciaKm: Math.round(route.distanciaKm * 10) / 10, aproximada: false } };
      }
      const km = Math.round(distanciaRectaKm(origen, destino) * 10) / 10;
      return {
        ruta: {
          geometria: { type: "LineString", coordinates: [[origen.lng, origen.lat], [destino.lng, destino.lat]] },
          distanciaKm: km,
          aproximada: true,
        },
      };
    },
    { small: true }
  );
};

// Distancia en linea recta (haversine) en km: solo para la ruta aproximada de respaldo.
const distanciaRectaKm = (a, b) => {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
