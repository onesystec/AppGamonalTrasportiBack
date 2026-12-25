import { prisma } from "../config/prisma.js";
import { areaKeysDeSolicitud, SOLICITUD_SERVICIOS } from "../constants/solicitudes.js";
import { AppError } from "../utils/AppError.js";
import { actorAreaKeys } from "../utils/areaAccess.js";
import { romeLocalToDate } from "../utils/romeTime.js";
import { sendPushToUserIds } from "./pushNotification.service.js";
import { getSignedUrlForKey } from "./storage.service.js";
import { geocodeAddress, geocodePreview } from "./geocoding.service.js";
import { calculateRoute } from "./routing.service.js";
import { verificarDestino } from "./destinoVerificacion.service.js";
import { aprendidoDe } from "./lectorAprendido.service.js";
import { paradasDelGiro, parseMercancia, parseServicioTexto } from "./servicioTexto.service.js";
import { etiquetasDeGiro } from "../utils/paradaGiro.js";
import { leerTextoExtra } from "./lecturaTexto.service.js";
import { avisarServicioDirecto, crearServicioDirecto, intentarServicioDirecto } from "./servicioDirecto.service.js";
import { SIN_ASIGNAR_CORREO } from "../constants/sinAsignar.js";
import { targaParaCliente, targasVisiblesDe } from "../utils/visibilidadCliente.js";
import { ETIQUETAS_APP } from "../constants/etiquetasApp.js";
import { notificaEsitoSolicitud } from "./collegamentoInvio.service.js";

// Registros limitados de un usuario CLIENTE (Piazza Spedizioni) y su paso a servicio real.
//  - El cliente carga la solicitud con pocos datos (cliente, destinazione, fecha y hora, km, pagado, varie) y ve su estado.
//  - La oficina (Admin y Responsables de esa area) la ve como solicitud pendiente, completa el formulario del servicio y, al crearlo,
//    la solicitud queda ACEPTADA y enlazada al servicio (linkSolicitudToRecord). Tambien puede rechazarla con un motivo.
//  - Del servicio real el cliente no ve nada: solo el estado de su solicitud.

const PERSON = { select: { id: true, nombre: true, apellido: true } };

// El servicio enlazado a una solicitud, con lo que el cliente puede ver (aplicativo, targa, nombre del chofer y sus fotos de bolla).
const RECORD_ASIGNADO = {
  select: {
    aplicativo: true,
    vehicle: { select: { targa: true } },
    driver: { select: { nombre: true, apellido: true, correoElectronico: true } },
    files: { where: { tipoArchivo: "BOLLA" }, orderBy: { createdAt: "asc" }, select: { id: true, archivoKey: true } },
  },
};

// Quien subio la solicitud (el usuario de la oficina o del cliente): nombre y cargo, para mostrar "Subido por".
const CREADOR = { select: { id: true, nombre: true, apellido: true, cargo: true, responsableTipo: true } };
const rolDe = (p) => (p.cargo === "ADMIN" ? (p.responsableTipo ? "Responsable" : "Admin") : p.cargo === "OWNER" ? "Owner" : p.cargo === "CLIENTE" ? "Cliente" : p.cargo);

const personName = (p) => (p ? `${p.nombre} ${p.apellido}`.trim() : null);

// Lo que se ve de un servicio ya creado a partir de la solicitud: el numero asignado (aplicativo), la targa y el nombre del chofer (nunca su telefono)
// y cuantas fotos de la bolla hay (solo si el usuario tiene el modulo FOTOS). Mismos datos que ya ve el cliente en su historial de servicios.
const asignadoDto = (record, { verFotos = false, visibles } = {}) =>
  record
    ? {
        aplicativo: record.aplicativo ?? null,
        // Un servicio directo que la oficina todavia no asigno lleva las fichas internas "Sin asignar": el cliente lo ve como sin chofer ni targa.
        targa: targaParaCliente(record.vehicle, visibles),
        chofer: record.driver && record.driver.correoElectronico !== SIN_ASIGNAR_CORREO ? personName(record.driver) : null,
        bollas: verFotos ? (record.files?.length ?? 0) : 0,
      }
    : null;

const toDto = (s, { office = false, verFotos = false, visibles } = {}) => ({
  id: s.id,
  servicio: s.servicio,
  servicioLabel: s.servicio === "EXTRA_PIAZZA" && s.zona ? `Extra Piazza ${s.zona === "ROMA" ? "Roma" : "Milano"}` : (SOLICITUD_SERVICIOS[s.servicio]?.label ?? s.servicio),
  zona: s.zona ?? null,
  cliente: s.cliente,
  destinazione: s.destinazione,
  // Giro dejado como pendiente: al completarlo, sus paradas se vuelven a leer del texto.
  paradas: s.servicio === "EXTRA_PIAZZA" && /^Giro \(/.test(s.destinazione ?? "") ? etiquetasDeGiro(paradasDelGiro(s.descripcion)) : [],
  fechaHora: s.fechaHora,
  etaPendiente: s.etaPendiente,
  km: s.km,
  kmTexto: s.kmTexto,
  pagato: s.pagato,
  pagato50: s.pagato50,
  fornitore: s.fornitore,
  autRitiro: s.autRitiro,
  varie: s.varie,
  varie2: s.varie2,
  descripcion: s.descripcion,
  aplicativo: s.aplicativo,
  ...(s.record !== undefined && !office ? { asignado: asignadoDto(s.record, { verFotos, visibles }) } : {}),
  choferIndicado: s.choferIndicado,
  ritiro: s.ritiro,
  shipment: s.shipment,
  orderNumero: s.orderNumero,
  tipoPedido: s.tipoPedido,
  calle: s.calle,
  cap: s.cap,
  pais: s.pais,
  estado: s.estado,
  motivoRechazo: s.motivoRechazo,
  createdAt: s.createdAt,
  recordId: s.recordId ?? null,
  ...(s.creadoPor ? { creadoPor: personName(s.creadoPor), creadoPorRol: rolDe(s.creadoPor) } : {}),
  ...(office ? { empresa: s.empresa?.nombre ?? null } : {}),
  // Llego por una app One Driver conectada (App Piazza): nombre de la empresa y ultimo problema al avisarle (para el boton "Reinvia").
  ...(s.recordRemotoId && office ? {
    origen: {
      empresa: (s.collegamento ?? s.empresa?.collegamento)?.remotoNome ?? s.empresa?.nombre ?? null,
      errore: (s.collegamento ?? s.empresa?.collegamento)?.ultimoErrore ?? null,
    },
  } : {}),
});

// --- Usuario cliente ---

export const requireRegistro = (user) => {
  if (!user.clienteModulos?.includes("REGISTRO")) throw new AppError("Non hai accesso a questa sezione", 403);
};

// Las solicitudes propias y las de su empresa (otros usuarios de la misma empresa cliente).
export const scopeWhere = (user) => ({ OR: [{ creadoPorId: user.id }, ...(user.clienteId ? [{ empresaId: user.clienteId }] : [])] });

const findOwned = async (user, id) => {
  const solicitud = await prisma.solicitudServicio.findFirst({ where: { id, ...scopeWhere(user) }, include: { creadoPor: CREADOR } });
  if (!solicitud) throw new AppError("Richiesta non trovata", 404);
  return solicitud;
};

// Mes (AAAA-MM) -> [desde, hasta) en hora de Roma.
const monthRange = (month) => {
  const [year, mon] = month.split("-").map(Number);
  const next = mon === 12 ? `${year + 1}-01` : `${year}-${String(mon + 1).padStart(2, "0")}`;
  return { gte: romeLocalToDate(`${month}-01`, "00:00"), lt: romeLocalToDate(`${next}-01`, "00:00") };
};

// Con month: las solicitudes de ese mes (como la hoja mensual del Excel). Sin month: las pendientes y las de los ultimos 60 dias.
export const listSolicitudesCliente = async (user, { month } = {}) => {
  requireRegistro(user);
  const since = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
  const when = month ? { fechaHora: monthRange(month) } : { OR: [{ estado: "PENDIENTE" }, { fechaHora: { gte: since } }] };
  const rows = await prisma.solicitudServicio.findMany({
    // Una solicitud aceptada cuyo servicio la oficina borro despues ya no existe para el cliente.
    where: { AND: [scopeWhere(user), when, { NOT: { estado: "ACEPTADA", recordId: null } }] },
    include: { record: RECORD_ASIGNADO, creadoPor: CREADOR },
    orderBy: { fechaHora: "desc" },
    take: 600,
  });
  const verFotos = Boolean(user.clienteModulos?.includes("FOTOS"));
  const visibles = await targasVisiblesDe(user.clienteVehiculos);
  return rows.map((s) => toDto(s, { verFotos, visibles }));
};

// Detalle de una solicitud ya aceptada, para la fila desplegable de la hoja: chofer, targa, numero asignado y las fotos de la bolla (URL firmada).
export const getDetalleSolicitudCliente = async (user, id) => {
  requireRegistro(user);
  const solicitud = await findOwned(user, id);
  const verFotos = Boolean(user.clienteModulos?.includes("FOTOS"));
  const record = solicitud.recordId ? await prisma.record.findUnique({ where: { id: solicitud.recordId }, ...RECORD_ASIGNADO }) : null;
  const asignado = asignadoDto(record, { verFotos, visibles: await targasVisiblesDe(user.clienteVehiculos) });
  const bollas = verFotos && record
    ? await Promise.all(
        record.files.map(async (f) => ({ id: f.id, url: await getSignedUrlForKey(f.archivoKey), esPdf: f.archivoKey.toLowerCase().endsWith(".pdf") }))
      )
    : [];
  return { asignado, bollas };
};

export const ownerAndResponsableIds = async (servicio, zona) => {
  const areaKeys = areaKeysDeSolicitud(servicio, zona);
  const users = await prisma.user.findMany({
    where: { estado: "ACTIVO", OR: [{ cargo: "OWNER" }, { cargo: "ADMIN", areasPermitidas: { hasSome: areaKeys } }] },
    select: { id: true },
  });
  return users.map((u) => u.id);
};

const notifyOffice = async (solicitud, user) => {
  try {
    const ids = await ownerAndResponsableIds(solicitud.servicio, solicitud.zona);
    await sendPushToUserIds(ids, {
      title: "Nueva solicitud de servicio",
      body: `${user.cliente?.nombre ?? `${user.nombre} ${user.apellido}`}: ${solicitud.cliente} - ${solicitud.destinazione}`,
      data: { type: "solicitud", solicitudId: solicitud.id },
    });
  } catch {
    // Best-effort: un fallo de push no debe romper la solicitud.
  }
};

// Los servicios de Extra Piazza (Milano y Roma) no tienen Shipment ni Order: esos datos no se guardan.
const sinNumeros = (servicio, data) => (servicio === "EXTRA_PIAZZA" ? { ...data, shipment: null, orderNumero: null } : data);

// Empresas con servicios directos (Client.serviciosDirectos): el servicio entra de una vez al Registro y la solicitud queda aceptada; el aviso a la oficina es de
// "servicio sin asignar". Las demas (o si el servicio no se pudo crear) siguen el camino de siempre: solicitud pendiente y aviso de solicitud nueva.
const despuesDeCrear = async (solicitud, user) => {
  const { solicitud: final, record } = await intentarServicioDirecto(solicitud, user, { creadoPor: CREADOR, record: RECORD_ASIGNADO });
  if (record) {
    void ownerAndResponsableIds(final.servicio, final.zona).then((ids) => avisarServicioDirecto(final, record, user, ids));
  } else {
    void notifyOffice(final, user);
  }
  // "directo" avisa al portal de que el servicio ya esta en el Registro de la oficina.
  return { ...toDto(final, { verFotos: Boolean(user.clienteModulos?.includes("FOTOS")), visibles: await targasVisiblesDe(user.clienteVehiculos) }), directo: Boolean(record) };
};

export const createSolicitudCliente = async (user, data) => {
  requireRegistro(user);
  const solicitud = await prisma.solicitudServicio.create({
    data: { ...sinNumeros(data.servicio, data), zona: data.servicio === "EXTRA_PIAZZA" ? (data.zona ?? "MILANO") : null, creadoPorId: user.id, empresaId: user.clienteId ?? null },
    include: { creadoPor: CREADOR },
  });
  return despuesDeCrear(solicitud, user);
};

export const updateSolicitudCliente = async (user, id, data) => {
  requireRegistro(user);
  const current = await findOwned(user, id);
  if (current.estado !== "PENDIENTE") throw new AppError("Si possono modificare solo le richieste in sospeso", 409);
  // La zona solo existe en Extra Piazza.
  const servicio = data.servicio ?? current.servicio;
  const zona = servicio === "EXTRA_PIAZZA" ? (data.zona ?? current.zona ?? "MILANO") : null;
  const solicitud = await prisma.solicitudServicio.update({ where: { id }, data: { ...sinNumeros(servicio, data), zona }, include: { creadoPor: CREADOR } });
  return toDto(solicitud);
};

export const deleteSolicitudCliente = async (user, id) => {
  requireRegistro(user);
  const current = await findOwned(user, id);
  if (current.estado === "ACEPTADA") throw new AppError("La richiesta è già stata accettata e non si può eliminare", 409);
  await prisma.solicitudServicio.delete({ where: { id } });
};

// --- Oficina (Admin y Responsables) ---

// Un Responsable solo ve las solicitudes de sus areas; el Admin ve todas.
const officeWhere = (actor) => {
  const keys = actorAreaKeys(actor);
  if (keys === null) return {};
  // Extra Piazza se reparte por zona: Milano (o sin zona) y Roma son areas distintas.
  const condiciones = Object.entries(SOLICITUD_SERVICIOS).flatMap(([tipo, def]) => {
    if (tipo !== "EXTRA_PIAZZA") return def.areaKeys.some((k) => keys.includes(k)) ? [{ servicio: tipo }] : [];
    const milano = keys.includes("piazza-milano");
    const roma = keys.includes("piazza-roma");
    if (milano && roma) return [{ servicio: tipo }];
    if (milano) return [{ servicio: tipo, OR: [{ zona: null }, { zona: "MILANO" }] }];
    return roma ? [{ servicio: tipo, zona: "ROMA" }] : [];
  });
  return { OR: condiciones };
};

const ORIGEN_APP = { select: { remotoNome: true, ultimoErrore: true } };
const OFFICE_INCLUDE = {
  creadoPor: CREADOR,
  empresa: { select: { nombre: true, collegamento: ORIGEN_APP } },
  collegamento: ORIGEN_APP,
};

export const listSolicitudesForActor = async (actor, { estado = "PENDIENTE" } = {}) => {
  const rows = await prisma.solicitudServicio.findMany({
    where: { ...officeWhere(actor), ...(estado === "TODAS" ? {} : { estado }) },
    include: OFFICE_INCLUDE,
    orderBy: estado === "PENDIENTE" ? { fechaHora: "asc" } : { updatedAt: "desc" },
    take: estado === "PENDIENTE" ? 300 : 100,
  });
  // Las que llegaron por una app conectada llevan su linea de tiempo (recibido, cambios que hizo la otra app, anulacion).
  const conectadas = rows.filter((s) => s.collegamentoId).map((s) => s.id);
  const cambios = conectadas.length
    ? await prisma.cambioServicio.findMany({ where: { solicitudId: { in: conectadas } }, orderBy: { createdAt: "asc" }, take: 500 })
    : [];
  return rows.map((s) => ({
    ...toDto(s, { office: true }),
    ...(s.collegamentoId
      ? {
          cambios: cambios
            .filter((c) => c.solicitudId === s.id)
            .map((c) => ({ id: c.id, label: ETIQUETAS_APP[c.campo] ?? c.campo, anterior: c.anterior, nuevo: c.nuevo, editor: c.editorNombre, createdAt: c.createdAt, hito: c.campo === "app_ricevuto" || c.campo === "app_annullata" })),
        }
      : {}),
  }));
};

const findForActor = async (actor, id) => {
  const solicitud = await prisma.solicitudServicio.findFirst({ where: { id, ...officeWhere(actor) }, include: OFFICE_INCLUDE });
  if (!solicitud) throw new AppError("Solicitud no encontrada", 404);
  return solicitud;
};

// Aviso a quien subio la solicitud: en italiano si es un usuario cliente (Piazza), en espanol si es de la oficina.
const notifyCreator = (solicitud, es, it, actorId) => {
  if (solicitud.creadoPorId === actorId) return undefined;
  const { title, body } = solicitud.creadoPor?.cargo === "CLIENTE" ? it : es;
  return sendPushToUserIds([solicitud.creadoPorId], { title, body, data: { type: "solicitud", solicitudId: solicitud.id } }).catch(() => {});
};

export const rechazarSolicitudForActor = async (actor, id, { motivo }) => {
  const current = await findForActor(actor, id);
  if (current.estado !== "PENDIENTE") throw new AppError("La solicitud ya fue revisada", 409);
  const solicitud = await prisma.solicitudServicio.update({
    where: { id },
    data: { estado: "RECHAZADA", motivoRechazo: motivo ?? null, revisadoPorId: actor.id, revisadoAt: new Date() },
    include: OFFICE_INCLUDE,
  });
  const detalle = `${solicitud.cliente} - ${solicitud.destinazione}${motivo ? `: ${motivo}` : ""}`;
  // Si vino de una app conectada, se le avisa que se rechazo (con el motivo).
  void notificaEsitoSolicitud(solicitud, "RIFIUTATO", motivo);
  void notifyCreator(solicitud, { title: "Solicitud rechazada", body: detalle }, { title: "Richiesta rifiutata", body: detalle }, actor.id);
  return toDto(solicitud, { office: true });
};

// Al crear el servicio real desde una solicitud: queda aceptada y enlazada. No rompe la creacion del servicio si la solicitud ya no esta
// pendiente (la borraron, otro la rechazo...): en ese caso no hace nada y devuelve false.
export const linkSolicitudToRecord = async (actor, solicitudId, recordId) => {
  try {
    const current = await findForActor(actor, solicitudId);
    if (current.estado !== "PENDIENTE") return false;
    const { count } = await prisma.solicitudServicio.updateMany({
      where: { id: solicitudId, estado: "PENDIENTE" },
      data: { estado: "ACEPTADA", recordId, revisadoPorId: actor.id, revisadoAt: new Date(), motivoRechazo: null },
    });
    if (count) {
      // Si vino de una app conectada, se le avisa que se acepto (y quien es el chofer y la targa, si ya estan).
      void notificaEsitoSolicitud({ ...current, id: solicitudId }, "ACCETTATO");
      const dato = `${current.cliente} - ${current.destinazione}`;
      void notifyCreator(current, { title: "Solicitud aceptada", body: `${dato} ya esta en el registro` }, { title: "Richiesta accettata", body: `${dato} è già nel registro` }, actor.id);
    }
    return count > 0;
  } catch (err) {
    console.error("No se pudo enlazar la solicitud con el servicio:", err.message);
    return false;
  }
};

// --- Servicio desde un texto pegado (oficina) ---
//  1. leerTextoForActor: el bot de reglas lee el texto y devuelve lo que entendio (Shipment, Order, cliente, tipo, ciudad, ETA) y los avisos. No guarda nada.
//  2. crearDesdeTextoForActor: con eso (corregido por quien pega), crea una solicitud PENDIENTE con el texto completo como descripcion.
//  3. La oficina la abre desde las pendientes, completa el resto del formulario y al crear el servicio queda aceptada (linkSolicitudToRecord).
// Por ahora solo DHL Milano.

const assertServicioDelActor = (actor, servicio, zona) => {
  const keys = actorAreaKeys(actor);
  if (keys !== null && !areaKeysDeSolicitud(servicio, zona).some((k) => keys.includes(k))) {
    throw new AppError("Non hai i permessi per questo tipo di servizio", 403);
  }
};

// Servicios o solicitudes pendientes que ya tienen ese Shipment u Order: para no cargar dos veces el mismo pedido. Los servicios viejos (sin las
// columnas nuevas) se reconocen porque el numero esta dentro de la descripcion.
const findDuplicados = async ({ shipment, orderNumero, codigo }) => {
  // Extra Piazza no tiene Shipment ni Order: se reconoce por su codigo ("S20602862"; con dos, "A / B").
  const codigos = codigo ? codigo.split("/").map((c) => c.trim()).filter(Boolean) : [];
  const numeros = [shipment, orderNumero, ...codigos].filter(Boolean);
  if (!numeros.length) return [];
  const [records, solicitudes] = await Promise.all([
    prisma.record.findMany({
      where: {
        OR: [
          ...(shipment ? [{ shipment }] : []),
          ...(orderNumero ? [{ orderNumero }] : []),
          ...codigos.map((c) => ({ codigo: { contains: c } })),
          ...numeros.map((n) => ({ descripcion: { contains: n } })),
        ],
      },
      select: { id: true, codigo: true, estado: true, fechaServicio: true },
      orderBy: { fechaServicio: "desc" },
      take: 3,
    }),
    prisma.solicitudServicio.findMany({
      where: {
        estado: "PENDIENTE",
        OR: [...(shipment ? [{ shipment }] : []), ...(orderNumero ? [{ orderNumero }] : []), ...codigos.map((c) => ({ descripcion: { contains: c } }))],
      },
      select: { id: true, cliente: true, fechaHora: true },
      take: 3,
    }),
  ]);
  return [
    ...records.map((r) => ({ tipo: "SERVICIO", id: r.id, codigo: r.codigo, estado: r.estado, fecha: r.fechaServicio })),
    ...solicitudes.map((r) => ({ tipo: "SOLICITUD", id: r.id, cliente: r.cliente, fecha: r.fechaHora })),
  ];
};

// Localiza los lugares que nombra el mensaje (AB Service): Google con cache; "localizado" es la direccion que encontro o null si no la encuentra.
const localizarLugares = (lugares = []) =>
  Promise.all(
    lugares.slice(0, 4).map(async (l) => {
      // El deposito de AB Service ya esta localizado (coordenadas conocidas): no se consulta a Google.
      if (l.fijo) return { ...l, localizado: l.texto };
      try {
        return { ...l, localizado: (await geocodePreview(l.texto)) ?? l.texto };
      } catch {
        return { ...l, localizado: null };
      }
    })
  );

export const leerTextoForActor = async (actor, { servicio, zona, texto }) => {
  assertServicioDelActor(actor, servicio, zona);
  const clients = await prisma.client.findMany({ select: { id: true, nombre: true } });
  const reglas = parseServicioTexto(texto, { clients, servicio, aprendido: await aprendidoDe(servicio) });
  // Extra Piazza no tiene formato fijo: ademas de las reglas lee la IA, que aprende de lo que la oficina deja al guardar.
  const extra = servicio === "EXTRA_PIAZZA" ? await leerTextoExtra(actor, { reglas, mercancia: parseMercancia(reglas.descripcion) }) : null;
  const { eta, ...leido } = extra
    ? { ...reglas, codigo: extra.codigo, ritiro: extra.ritiro, ciudad: extra.consegna, paradas: extra.paradas, eta: extra.eta, lugares: extra.lugares, avisos: extra.avisos }
    : reglas;
  // La direccion de entrega se confirma con el pais y el CAP (formato y lo que encuentra Google); si falta el pais se deduce.
  const destino = await verificarDestino(leido);
  const parsed = { ...leido, pais: destino.pais, avisos: [...leido.avisos, ...destino.avisos] };
  return {
    ...parsed,
    verificacion: destino.verificacion,
    mercancia: extra?.mercancia ?? parseMercancia(parsed.descripcion),
    lecturaId: extra?.lecturaId ?? null,
    lugares: await localizarLugares(parsed.lugares),
    eta: eta?.toISOString() ?? null,
    duplicados: await findDuplicados(parsed),
  };
};

export const crearDesdeTextoForActor = async (actor, data) => {
  assertServicioDelActor(actor, data.servicio, data.zona);
  const solicitud = await prisma.solicitudServicio.create({
    data: { ...sinNumeros(data.servicio, data), zona: data.servicio === "EXTRA_PIAZZA" ? (data.zona ?? "MILANO") : null, creadoPorId: actor.id, empresaId: null },
    include: OFFICE_INCLUDE,
  });
  // La consegna pasa directo al Registro (con chofer y vehiculo "Sin asignar"): la oficina completa o corrige el resto desde ahi. Si el servicio no se puede
  // crear, la solicitud queda PENDIENTE como siempre y no se pierde nada.
  try {
    const record = await crearServicioDirecto(solicitud);
    const aceptada = await prisma.solicitudServicio.update({
      where: { id: solicitud.id },
      data: { estado: "ACEPTADA", recordId: record.id, revisadoAt: new Date(), motivoRechazo: null },
      include: OFFICE_INCLUDE,
    });
    return toDto(aceptada, { office: true });
  } catch (err) {
    console.error("[desde-texto] no se pudo crear el servicio, queda como solicitud pendiente:", err.message);
    return toDto(solicitud, { office: true });
  }
};

// Lector de texto para el usuario cliente (Piazza): igual que el de la oficina pero sin lista de clientes (el "cliente" de la solicitud es el cliente
// final, texto libre) y los duplicados se buscan solo entre sus propias solicitudes.
export const leerTextoCliente = async (user, { servicio, texto }) => {
  requireRegistro(user);
  if (!SOLICITUD_SERVICIOS[servicio]) throw new AppError("Tipo di servizio non valido", 400);
  const { eta, ...leido } = parseServicioTexto(texto, { servicio });
  const destino = await verificarDestino(leido);
  const parsed = { ...leido, pais: destino.pais, avisos: [...leido.avisos, ...destino.avisos] };
  const lugares = await localizarLugares(parsed.lugares);
  const numeros = [parsed.shipment && { shipment: parsed.shipment }, parsed.orderNumero && { orderNumero: parsed.orderNumero }].filter(Boolean);
  const repetidas = numeros.length
    ? await prisma.solicitudServicio.findMany({
        where: { AND: [scopeWhere(user), { OR: numeros }] },
        select: { id: true, cliente: true, fechaHora: true, estado: true },
        take: 3,
      })
    : [];
  return {
    ...parsed,
    verificacion: destino.verificacion,
    lugares,
    eta: eta?.toISOString() ?? null,
    duplicados: repetidas.map((r) => ({ tipo: "SOLICITUD", id: r.id, cliente: r.cliente, estado: r.estado, fecha: r.fechaHora })),
  };
};

// Registrar con un solo paso (portal de Piazza): el cliente pega todo el texto y se crea la solicitud con lo que se pudo leer. Lo que falte (cliente, ciudad, ETA,
// codigos...) queda vacio y la hoja lo pinta en rojo para completarlo ahi mismo. Si ya hay una solicitud suya con el mismo Shipment / Order / codigo, avisa antes
// de duplicarla (confirmar = true la crea igual). Sin ninguna señal de que sea un servicio, no crea nada.
export const registrarDesdeTextoCliente = async (user, { servicio, zona, fecha, texto, confirmar = false }) => {
  requireRegistro(user);
  if (!SOLICITUD_SERVICIOS[servicio]) throw new AppError("Tipo di servizio non valido", 400);
  const { eta, ...parsed } = parseServicioTexto(texto, { servicio });
  const legible = [parsed.shipment, parsed.orderNumero, parsed.ciudad, parsed.cliente, parsed.ritiro, eta].some(Boolean);
  if (!legible) throw new AppError("Non sono riuscito a leggere nessun dato dal testo: controlla di aver incollato il messaggio completo del servizio", 422);

  const numeros = [parsed.shipment && { shipment: parsed.shipment }, parsed.orderNumero && { orderNumero: parsed.orderNumero }].filter(Boolean);
  const repetidas = numeros.length
    ? await prisma.solicitudServicio.findMany({
        where: { AND: [scopeWhere(user), { OR: numeros }] },
        select: { id: true, cliente: true, fechaHora: true, estado: true, destinazione: true },
        take: 3,
      })
    : [];
  if (repetidas.length > 0 && !confirmar) {
    return {
      creada: false,
      duplicados: repetidas.map((r) => ({ id: r.id, cliente: r.cliente, destinazione: r.destinazione, estado: r.estado, fecha: r.fechaHora })),
      avisos: parsed.avisos,
    };
  }

  const solicitud = await prisma.solicitudServicio.create({
    data: {
      servicio,
      zona: servicio === "EXTRA_PIAZZA" ? (zona ?? "MILANO") : null,
      cliente: parsed.cliente ?? "",
      destinazione: parsed.ciudad ?? "",
      fechaHora: eta ?? (fecha ? romeLocalToDate(fecha, "08:00") : new Date()),
      etaPendiente: !eta,
      km: parsed.km ?? null,
      descripcion: parsed.descripcion.slice(0, 4000),
      // Extra Piazza no tiene Shipment ni Order.
      shipment: servicio === "EXTRA_PIAZZA" ? null : parsed.shipment,
      orderNumero: servicio === "EXTRA_PIAZZA" ? null : parsed.orderNumero,
      tipoPedido: parsed.tipoPedido,
      calle: parsed.calle ?? null,
      cap: parsed.cap ?? null,
      pais: parsed.pais ?? null,
      aplicativo: parsed.aplicativo,
      ritiro: parsed.ritiro,
      creadoPorId: user.id,
      empresaId: user.clienteId ?? null,
    },
    include: { creadoPor: CREADOR },
  });
  return { creada: true, solicitud: await despuesDeCrear(solicitud, user), avisos: parsed.avisos };
};

// Ruta estimada ritiro -> consegna de una solicitud de Extra Piazza: solo una pista para quien escribe el KM a mano (nunca se guarda sola).
// Los giros ("Giro (4 tappe)") no tienen una sola entrega, asi que no se estiman.
export const rutaEstimadaForActor = async (actor, id) => {
  const s = await findForActor(actor, id);
  if (s.servicio !== "EXTRA_PIAZZA" || !s.ritiro || !s.destinazione || /^giro\b/i.test(s.destinazione)) return { km: null };
  try {
    const [a, b] = await Promise.all([geocodeAddress(s.ritiro), geocodeAddress(s.destinazione)]);
    const ruta = await calculateRoute([a, b]);
    return { km: ruta ? Math.round(ruta.distanciaKm * 10) / 10 : null };
  } catch {
    return { km: null };
  }
};

// Al borrar un servicio de la oficina, la solicitud del cliente que lo origino se borra tambien (si no, el cliente seguiria viendo una fila fantasma).
export const deleteSolicitudesOfRecord = async (recordId) => {
  // Si el servicio vino de una app conectada, se le avisa que ya no se va a hacer (antes de borrar la solicitud).
  const conectadas = await prisma.solicitudServicio.findMany({ where: { recordId, collegamentoId: { not: null } }, select: { id: true, collegamentoId: true, recordRemotoId: true } });
  for (const c of conectadas) void notificaEsitoSolicitud(c, "RIFIUTATO", "Servizio eliminato");
  return prisma.solicitudServicio.deleteMany({ where: { recordId } });
};
