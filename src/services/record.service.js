import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_CORREO, SIN_ASIGNAR_TARGA } from "../constants/sinAsignar.js";
import { ESTADOS_CORTADOS } from "../utils/kmReclamo.js";
import { abrirReclamoSiCorresponde, cerrarReclamo } from "./kmReclamoApertura.service.js";
import { esAortic } from "../utils/aortic.js";
import { exigeBollaEntrega, faltaRetiro, salidaAlConfirmar } from "../utils/retiro.js";
import {
  createRecord as createRecordModel,
  deleteRecordById,
  findRecordById,
  findRecords,
  findRecordsResumen,
  findRecordIdsForExport,
  findRecordsForExportByIds,
  findRecordsPending,
  findRecordsSinAsignar,
  findRecordsSummary,
  releaseCombustiblesOfRecord,
  releaseMancatosOfRecord,
  releaseMancatosOutsideVehicles,
  searchRecords,
  updateRecordById,
} from "../models/record.model.js";
import { findUserById, findUserLocationById } from "../models/user.model.js";
import { assertBollaEntrega, createFileForRecord, purgeFilesForRecord } from "./recordFile.service.js";
import { rematchAssignmentsForVehicle } from "./assignmentRematch.service.js";
import { getSinAsignar, getSinCliente } from "./sinAsignar.service.js";
import { declararVehiculo } from "./cronologiaVehicular.service.js";
import { anotarVehiculo, EVENTOS_VEHICULO, registrarEntrega, vehiculoActualDe } from "./vehiculoHistorial.service.js";
import { computeRecorridoSafe } from "./recorridoReal.service.js";
import { syncRelevoForRecord } from "./traspaso.service.js";
import { groupFuelByRecord } from "../models/combustible.model.js";
import { computeFaltantes } from "../utils/faltantes.js";
import { attachFaltantes } from "./faltantes.service.js";
import { effectiveFuel, fuelNeedsAudit } from "../utils/fuelCost.js";
import { effectiveTolls } from "../utils/tollCost.js";
import { groupMancatosByRecord, sumMancatosByRecord } from "../models/mancato.model.js";
import { findVehicleById } from "../models/vehicle.model.js";
import { kmFacturables } from "../utils/kmFacturables.js";
import { precioKmAutomatico } from "./tarifas.service.js";
import { geocodeAddress, geocodeComponents, geocodeStops } from "./geocoding.service.js";
import { PAISES } from "../constants/paises.js";
import { clientePorDefecto } from "../utils/clientePorDefecto.js";
import { findClients } from "../models/client.model.js";
import { calculateRoute } from "./routing.service.js";
import { LOCATION_FRESH_MINUTES } from "./user.service.js";
import { getFreshVehiclePositionByTarga } from "./velocityFleet.service.js";
import { env } from "../config/env.js";
import { defaultSalidaFor, primeraParada, recojoDeclarado, sinEspera } from "../constants/salidaPorDefecto.js";
import { pasosDe, routePoints } from "../constants/brennero.js";
import { soloEntregado } from "../config/payRates.js";
import { toRomeParts } from "../constants/appsheetMaps.js";
import { OPEN_STATES, setGroupOpenEstado } from "../models/compactado.model.js";
import { viajesAplican } from "../config/viajes.js";
import { circuitoDeServicio, ensureCircuitSafe, recalcularViajes } from "./rutaEstimada.service.js";
import { ultimosPorChofer } from "../utils/aplicativos.js";
import { canAccessRecordArea, recordAreaWhere } from "../utils/areaAccess.js";
import { AppError } from "../utils/AppError.js";
import { chunk, EXPORT_CHUNK_SIZE } from "../utils/chunk.js";
import { buildLocalDateRange } from "../utils/dateRange.js";
import { romeDay, romeLocalToDate } from "../utils/romeTime.js";
import { deleteSolicitudesOfRecord } from "./solicitud.service.js";
import { avisarLlegadaEstimada, sincronizzaAperti, sincronizzaSicuro } from "./collegamentoInvio.service.js";
import { estimarLlegada } from "./seguimiento.service.js";
import { posicionRetiroSchema } from "../validators/record.validator.js";
import { reabrirAvisos } from "./relevoCliente.service.js";
import { codigoDesdeShipment } from "./codigoDhl.service.js";
import { registrarCambiosOficina } from "./cambiosCliente.service.js";
import { codigoExtraDeTexto } from "./servicioTexto.service.js";

const isPrivileged = (actor) => actor.cargo === "OWNER" || actor.cargo === "ADMIN";

// Recursos Humanos con el interruptor que le activa el Owner (User.rrhhVeServicios): ve los Registros como la oficina, pero SOLO para leer y sin importes
// (recibe la misma version sin datos economicos que ve un chofer de sus servicios, ademas sin el costo de los peajes). Solo las listas: el detalle, la edicion
// y todo lo demas siguen cerrados (ver rrhhGate).
export const isRrhhViewer = (actor) => actor.cargo === "RRHH" && Boolean(actor.rrhhVeServicios);
const seesAllRecords = (actor) => isPrivileged(actor) || isRrhhViewer(actor);

// Un Responsable (ADMIN) solo ve/gestiona los servicios de las areas que el Admin le marco
// (User.areasPermitidas, ver utils/areaAccess.js); el Admin (OWNER) no tiene restriccion. Sin ninguna
// area marcada no ve ningun servicio: deny-by-default.
export const spedizzioneFilterForActor = (actor) => recordAreaWhere(actor);

// Filtro de las listas y conteos que usa la oficina: ademas del area del actor, solo los servicios
// originales. El segundo tramo de un traspaso entre choferes (la "continuacion") no es un servicio
// mas para el cliente ni para los totales: se ve desde su servicio original.
export const listFilterForActor = (actor) =>
  seesAllRecords(actor)
    ? { ...(spedizzioneFilterForActor(actor) ?? {}), servicioOrigenId: null }
    : spedizzioneFilterForActor(actor);


export const assertAccess = (actor, record) => {
  if (actor.cargo === "OWNER" || record.driverId === actor.id) return;
  if (isPrivileged(actor) && canAccessRecordArea(actor, record)) return;
  throw new AppError("No tienes permisos para realizar esta accion", 403);
};

export const assertDriverActivo = async (driverId) => {
  const driver = await findUserById(driverId);
  if (!driver || driver.estado !== "ACTIVO") {
    throw new AppError("El conductor indicado no existe o esta inactivo", 400);
  }
  return driver;
};

const ACEPTACION_PENDIENTE = ["PENDIENTE", "VEHICULO_PENDIENTE"];

// La aceptacion del chofer solo se exige mientras el servicio esta abierto. Si la oficina ya lo entrego, anulo o
// reprogramo, el chofer tiene que poder cargar sus horas, peajes y carburante aunque no lo hubiera aceptado.
export const requiereConfirmacionChofer = (record) =>
  OPEN_STATES.includes(record.estado) && ACEPTACION_PENDIENTE.includes(record.aceptacionChofer);

// Al sacar un servicio de los estados abiertos, el "Por aceptar" que quedara pendiente ya no aplica: se borra.
const sinAceptacionSiCerrado = (record, payload) => {
  const estado = payload.estado ?? record.estado;
  const aceptacion = "aceptacionChofer" in payload ? payload.aceptacionChofer : record.aceptacionChofer;
  return !OPEN_STATES.includes(estado) && ACEPTACION_PENDIENTE.includes(aceptacion) ? { ...payload, aceptacionChofer: null } : payload;
};

export const assertChoferConfirmado = (actor, record) => {
  if (actor.cargo === "CHOFER" && requiereConfirmacionChofer(record)) {
    throw new AppError("Acepta el servicio y confirma el vehículo primero", 409);
  }
};

// Cualquiera que maneje el servicio (chofer, o un responsable en modo chofer) lo acepta: ahi recibe la matricula.
export const estadoAceptacionInicial = (driver) =>
  driver && driver.correoElectronico !== SIN_ASIGNAR_CORREO ? "PENDIENTE" : null;

const flotaDisponible = { estado: "DISPONIBLE", archivado: false, targa: { not: SIN_ASIGNAR_TARGA } };

const cargaAsignacionChofer = async (actor, id) => {
  const record = await findRecordById(id);
  if (!record || actor.cargo !== "CHOFER" || record.driverId !== actor.id) throw new AppError("Servicio asignado no encontrado", 404);
  if (!OPEN_STATES.includes(record.estado)) throw new AppError("El servicio ya no está abierto", 409);
  return record;
};

export const aceptarAsignacionChofer = async (actor, id) => {
  const record = await cargaAsignacionChofer(actor, id);
  if (!requiereConfirmacionChofer(record)) throw new AppError("El servicio no está pendiente de aceptación", 409);
  // Clientes abiertos antes del despliegue esperan este paso para mostrar el selector.
  // La respuesta permite abrirlo sin escribir una aceptación incompleta en la base.
  return toResponse({ ...record, aceptacionChofer: "VEHICULO_PENDIENTE" }, actor);
};

export const listarVehiculosParaAsignacion = async (actor, id) => {
  const record = await cargaAsignacionChofer(actor, id);
  if (!requiereConfirmacionChofer(record)) throw new AppError("El servicio no está pendiente de aceptación", 409);
  return prisma.vehiculo.findMany({ where: flotaDisponible, select: { id: true, targa: true, modelo: true }, orderBy: { targa: "asc" } });
};

const guardarAsignacionChofer = async (record, data) => {
  try {
    return await updateRecordById(record.id, data, {
      driverId: record.driverId,
      vehicleId: record.vehicleId,
      aceptacionChofer: record.aceptacionChofer,
      estado: record.estado,
    });
  } catch (err) {
    if (err?.code === "P2025") throw new AppError("Cambió la asignación del servicio. Actualiza la ficha.", 409);
    throw err;
  }
};

// Campos operativos que un CHOFER puede editar en su propio record; el resto (economico,
// relaciones, etc.) se ignora si viene de un CHOFER, igual que SELF_EDITABLE_FIELDS en user.service.js.
const SELF_EDITABLE_FIELDS = [
  "horasDia",
  "horasNoche",
  "tiempoEspera",
  "estado",
  "comentarios",
  "kilometrosReales",
  "sinPeajeIda",
  "sinPeajeVuelta",
  "sinCombustible",
];

// Campos de un servicio que deciden a que servicio pertenece un peaje (ver
// mancatoMatching.service.js). "stops" cambia la duracion de la ruta.
const RELEVANT_FOR_MATCHING = [
  "vehiculoFinalId",
  "fechaRetiro",
  "fechaServicio",
  "eta",
  "vehicleId",
  "driverId",
  "estado",
  "stops",
  "rutaDuracionMin",
];

// Punto de salida de un servicio: el elegido en el formulario o, si nunca se eligio, el deposito. Desde SIN_ESPERA_DESDE nunca es un
// lugar de espera: sin recojo declarado es la primera parada (null si todavia no hay paradas ubicadas).
const salidaOf = (record) => {
  if (sinEspera(record.fechaServicio)) return recojoDeclarado(record) ?? primeraParada(record.stops);
  return record.salidaLat != null && record.salidaLng != null
    ? { direccion: record.salidaDireccion ?? "Salida", lat: record.salidaLat, lng: record.salidaLng }
    : (({ direccion, lat, lng }) => ({ direccion, lat, lng }))(defaultSalidaFor(record));
};

// Desde donde se calcula la ruta de un servicio (null = desde su primera parada).
const inicioDeRuta = (record, salida) => {
  if (!sinEspera(record.fechaServicio)) return salida ?? defaultSalidaFor(record);
  return recojoDeclarado({ ...record, salidaDireccion: salida?.direccion, salidaLat: salida?.lat ?? null, salidaLng: salida?.lng ?? null });
};

// De lo que manda el formulario ({ direccion, lat?, lng? }) al punto con coordenadas. Con coordenadas
// (sugerencia con ubicacion exacta) no se geocodifica; sin ellas se geocodifica el texto, y si no se
// encuentra se avisa en vez de aproximar a la ciudad: una salida mal ubicada cambia toda la ruta.
const resolveSalida = async (input) => {
  if (!input) return null;
  if (input.lat != null && input.lng != null) {
    return { direccion: input.direccion, lat: input.lat, lng: input.lng };
  }
  const { lat, lng } = await geocodeAddress(input.direccion);
  return { direccion: input.direccion, lat, lng };
};

const salidaColumns = (salida) => ({
  salidaDireccion: salida?.direccion ?? null,
  salidaLat: salida?.lat ?? null,
  salidaLng: salida?.lng ?? null,
});

const esDhlAb = (spedizzione) => spedizzione === "DHL" || spedizzione === "AB_SERVICE";

// Si Google no encuentra la calle de un destino unico, se aproxima con lo que va despues de la primera coma (la localidad).
const localidadEscrita = (direcciones = []) => {
  if (direcciones.length !== 1 || typeof direcciones[0] !== "string") return undefined;
  const coma = direcciones[0].indexOf(",");
  return coma > 0 ? direcciones[0].slice(coma + 1).trim() || undefined : undefined;
};

// Ciudad y pais (vacio = Italia) del ultimo destino escrito. Una sugerencia con coordenadas no se consulta.
const ubicacionDe = async (direcciones = []) => {
  const ultima = direcciones.at(-1);
  if (typeof ultima !== "string") return {};
  const partes = await geocodeComponents(ultima).catch(() => null);
  const pais = partes?.pais && partes.pais !== "IT" && PAISES.includes(partes.pais) ? partes.pais : null;
  return { ciudad: partes?.localidad ?? null, pais };
};

// Geocodifica las paradas (en orden) y calcula la ruta salida -> paradas. Devuelve
// el payload listo para mezclar en la data que se manda a Prisma. fallbackCiudad: si
// una parada no geocodifica, geocodeStops la aproxima al centro de esa ciudad en vez
// de fallar el registro entero (ver geocoding.service.js).
const buildStopsPipeline = async (direcciones, fallbackCiudad, salida = defaultSalidaFor(), alreadyGeocoded = null, pasos = []) => {
  // Servicio sin destino todavia: no hay ruta que calcular.
  if (direcciones.length === 0) return { stopsCreate: [], destinazione: "", rutaDistanciaKm: null, rutaDuracionMin: null, rutaGeometria: null, rutaCalculadaAt: null };
  const stopsGeocoded = alreadyGeocoded ?? (await geocodeStops(direcciones, fallbackCiudad));
  const ruta = await calculateRoute(routePoints(salida ?? stopsGeocoded[0], stopsGeocoded, pasos));

  return {
    stopsCreate: stopsGeocoded.map((s, i) => ({
      orden: i,
      direccion: s.direccion,
      lat: s.lat,
      lng: s.lng,
      geocodedAt: new Date(),
    })),
    destinazione: stopsGeocoded[stopsGeocoded.length - 1].direccion,
    rutaDistanciaKm: ruta?.distanciaKm ?? null,
    rutaDuracionMin: ruta?.duracionMin ?? null,
    rutaGeometria: ruta?.geometria ?? null,
    rutaCalculadaAt: ruta ? new Date() : null,
  };
};

// Las paradas pueden llegar como texto o como { direccion, lat?, lng? }. Si traen coordenadas y no son las que
// ya tiene la parada, cuentan como cambio (aunque el texto sea el mismo).
const stopsUnchanged = (existingStops, stopsInput) =>
  existingStops.length === stopsInput.length &&
  existingStops.every((stop, i) => {
    const next = typeof stopsInput[i] === "string" ? { direccion: stopsInput[i] } : stopsInput[i];
    if (stop.direccion.trim().toLowerCase() !== next.direccion.trim().toLowerCase()) return false;
    return next.lat == null || (stop.lat === next.lat && stop.lng === next.lng);
  });

// Traspaso entre choferes. Del lado del servicio original: quien lo termino ("relevo"); del lado de
// la continuacion: de quien lo recibio ("origen").
const toRelevo = (record) => {
  const next = record.continuaciones?.[0];
  return next
    ? {
        recordId: next.id,
        codigo: next.codigo,
        driverId: next.driverId,
        chofer: next.driver,
        traspasoHora: next.traspasoHora ?? null,
        lugar: next.traspasoLugar ?? null,
        estado: next.estado,
      }
    : null;
};
const toOrigen = (record) =>
  record.servicioOrigen
    ? {
        recordId: record.servicioOrigen.id,
        codigo: record.servicioOrigen.codigo,
        chofer: record.servicioOrigen.driver,
        lugar: record.traspasoLugar ?? null,
        desde: record.traspasoDesde ?? null,
        finJornada: record.servicioOrigen.horaFinReal ?? null,
      }
    : null;

// Reprogramacion: del lado del servicio que se reprogramo, el detalle y el servicio nuevo (ver reprogramacion.service.js).
const toReprogramado = (record) =>
  record.reprogramadoAt
    ? { at: record.reprogramadoAt, ...(record.reprogramacion ?? {}) }
    : null;

// Km reclamados por el chofer en un servicio cortado y su revision (ver kmReclamo.service.js). Sin importes.
const toReclamoKm = (record) => (record.kmReclamoEstado ? { ...(record.kmReclamo ?? {}), estado: record.kmReclamoEstado } : null);

// Anulacion con km (ver anulacion.service.js): el servicio se anulo despues de que el chofer manejo y se factura/paga por esos km.
const toAnulado = (record) => (record.anuladoAt ? { at: record.anuladoAt, ...(record.anulacion ?? {}) } : null);

// Jornada declarada por el chofer y su estado de aprobacion (ver utils/workHours.js).
// "esperaMin" se reconstruye de tiempoEspera (horas) para que el formulario trabaje en minutos.
export const toJornada = (record) => ({
  inicio: record.horaInicioReal ?? null,
  fin: record.horaFinReal ?? null,
  pausaMin: record.pausaMin ?? 0,
  esperaMin: record.tiempoEspera ? Math.round(record.tiempoEspera * 60) : 0,
  horasDia: record.horasDia ?? null,
  horasNoche: record.horasNoche ?? null,
  estado: record.horasEstado ?? null,
  enviadasAt: record.horasEnviadasAt ?? null,
  revisadasAt: record.horasRevisadasAt ?? null,
  nota: record.horasNota ?? null,
  declaradas: record.horasDeclaradas ?? null,
  finFueraDeBase: record.finFueraDeBase ?? false,
  // Aprobadas solas por el sistema porque quedaron dentro de lo planificado (sin pasar por la cola de aprobacion).
  auto: Boolean(record.horasDeclaradas?.autoAprobada),
});

// Resumen de combustible de un servicio. En el detalle trae los comprobantes ("combustibles");
// en los listados solo la suma y la cantidad (ver attachFuel).
const toFuelSummary = (record) => {
  const items = record.combustibles;
  const receiptsCount = items ? items.length : (record.fuelCount ?? 0);
  const receiptsTotal = items ? items.reduce((sum, c) => sum + Number(c.monto), 0) : (record.fuelSum ?? 0);
  const manual = record.costoCombustible ?? null;
  const { fuente, total } = effectiveFuel({ manual, receiptsTotal, receiptsCount });
  return {
    fuente,
    total,
    manual,
    comprobantes: {
      count: receiptsCount,
      total: Math.round(receiptsTotal * 100) / 100,
      items: items?.map((c) => ({
        id: c.id,
        monto: Number(c.monto),
        fechaHora: c.fechaHora,
        metodo: c.metodo,
        asignacion: c.asignacion,
      })),
    },
    // El valor a mano es casi el doble o mas de lo que suman los comprobantes: a auditar.
    auditar: fuelNeedsAudit({ manual, receiptsTotal, receiptsCount }),
  };
};

// Peajes efectivos de un servicio: los mancatos asignados si hay, si no lo cargado a mano (ver utils/tollCost.js).
// En el detalle vienen los mancatos; en los listados solo la suma y la cantidad (ver attachFuel).
const toTollSummary = (record) => {
  const items = record.mancatos;
  const mancatosCount = items ? items.length : (record.mancatoCount ?? 0);
  const mancatosTotal = items ? items.reduce((sum, m) => sum + Number(m.costo), 0) : (record.mancatoSum ?? 0);
  const manual = record.peajes ?? null;
  const { fuente, total, estimado } = effectiveTolls({ manual, mancatosTotal, mancatosCount, estimado: record.peajesEstimadoEur ?? 0 });
  return {
    fuente,
    total,
    manual,
    mancatos: { count: mancatosCount, total: Math.round(mancatosTotal * 100) / 100 },
    // Respaldo cuando el chofer no subio los mancatos de algun sentido: lo que costarian los peajes por los que paso (ver peajesEstimados.service.js).
    estimado: record.peajesEstimado ? { total: estimado, fuente: record.peajesEstimado.fuente, tramos: record.peajesEstimado.tramos } : null,
  };
};

// Suma y cantidad de comprobantes de combustible y de peajes (mancatos) por servicio para los listados (sin traer
// cada uno).
const loadFuelTotals = () => Promise.all([groupFuelByRecord(), sumMancatosByRecord()]);

const applyFuelTotals = (records, [groups, mancatoGroups]) => {
  const byRecord = new Map(groups.map((g) => [g.recordId, g]));
  const mancatosByRecord = new Map(mancatoGroups.map((g) => [g.recordId, g]));
  for (const record of records) {
    const group = byRecord.get(record.id);
    record.fuelSum = Number(group?._sum.monto ?? 0);
    record.fuelCount = group?._count._all ?? 0;
    const mancatos = mancatosByRecord.get(record.id);
    record.mancatoSum = Number(mancatos?._sum.costo ?? 0);
    record.mancatoCount = mancatos?._count._all ?? 0;
  }
  return records;
};

const attachFuel = async (records) => (records.length === 0 ? records : applyFuelTotals(records, await loadFuelTotals()));

// Lista con sus totales y faltantes. Los totales y los mancatos por tramo son de todos los servicios, asi que se piden a la vez que la lista.
const conExtras = async (consulta) => {
  const [records, totals, mancatoGroups] = await Promise.all([consulta, loadFuelTotals(), groupMancatosByRecord()]);
  return attachFaltantes(applyFuelTotals(records, totals), { mancatoGroups });
};

// Que le falta subir al servicio (peajes de ida/vuelta, combustible). Si el listado no trajo los datos para
// saberlo, null: mejor no marcar nada que marcar en rojo por error.
const faltantesOf = (record) =>
  record.mancatos || record.faltantesCounts ? computeFaltantes(record, record.faltantesCounts, record.faltantesDay) : null;

// Peajes asignados a un servicio (solo en el detalle; el listado no los trae).
const toMancatosSummary = (mancatos) =>
  mancatos?.map((m) => ({
    id: m.id,
    numero: m.numero,
    fechaHoraTransito: m.fechaHoraTransito,
    tramo: m.tramo,
    asignacion: m.asignacion,
    costo: Number(m.costo),
    pagado: m.pagado,
  }));

const computeTotals = (record) => {
  // Km facturables (en DHL y AB Service los km del cliente son de ida: se cuentan x2) por el precio por km.
  const precioKm = record.precioKm ?? 0;
  const totalKm = kmFacturables(record) * precioKm;

  // costoCombustible y pagoRecibido quedan fuera del total a proposito.
  const total =
    totalKm +
    (record.areaC ?? 0) +
    (record.costoEspera ?? 0) +
    (record.costoTraforoFrejusBrennero ?? 0) +
    toTollSummary(record).total +
    (record.vignetta ?? 0) +
    (record.costoHotel ?? 0) +
    (record.costoOtros ?? 0);

  return { totalKm, total };
};

// Diferencia entre lo que reporto el chofer y lo que se planifico, para que
// OWNER/ADMIN puedan detectar desvios. null si todavia no hay dato real cargado.
const computeKmDiff = (record) =>
  record.kilometrosReales != null && record.kilometros != null
    ? Math.round((record.kilometrosReales - kmFacturables(record)) * 10) / 10
    : null;

const etaVisible = (record) => (record.etaPendiente ? null : record.eta);
// Relleno de un servicio sin ETA: el final de su dia (hora de Roma), solo para ordenarlo.
const finDelDia = (fecha) => romeLocalToDate(romeDay(fecha), "23:59");

const toFacturacion = (record, totalKm) => {
  const esperado = Math.round(totalKm * 100) / 100;
  const recibido = record.pagoRecibido ?? null;
  return {
    esperado,
    recibido,
    diferencia: recibido != null && record.precioKm != null ? Math.round((recibido - esperado) * 100) / 100 : null,
  };
};

const toFullResponse = (record) => {
  const { totalKm, total } = computeTotals(record);
  return {
    id: record.id,
    estado: record.estado,
    aceptacionChofer: record.aceptacionChofer,
    driver: record.driver,
    vehicle: record.vehicle,
    client: record.client,
    origenApp: record.solicitud?.collegamento?.remotoNome ?? null,
    fechaServicio: record.fechaServicio,
    eta: etaVisible(record),
    etaPendiente: Boolean(record.etaPendiente),
    fechaRetiro: record.fechaRetiro,
    pasaPorBrennero: Boolean(record.pasaPorBrennero),
    pasaPorFrejus: Boolean(record.pasaPorFrejus),
    retiroPaqueteAt: record.retiroPaqueteAt ?? null,
    retiroConfirmadoAt: record.retiroConfirmadoAt ?? null,
    cierreSolicitado: record.cierreSolicitado ?? null,
    retiroPendiente: faltaRetiro(record),
    mancatos: toMancatosSummary(record.mancatos),
    faltantes: faltantesOf(record),
    compactado: record.compactado ?? null,
    circuito: record.circuito ?? null,
    recorridoEstado: record.recorridoEstado ?? null,
    descripcion: record.descripcion,
    codigo: record.codigo,
    destinazione: record.destinazione,
    ciudad: record.ciudad,
    pais: record.pais ?? null,
    aplicativo: record.aplicativo,
    shipment: record.shipment ?? null,
    orderNumero: record.orderNumero ?? null,
    tipoPedido: record.tipoPedido ?? null,
    mercePesoKg: record.mercePesoKg ?? null,
    merceDimensiones: record.merceDimensiones ?? null,
    merceBultos: record.merceBultos ?? null,
    bollasRetiro: record.files?.filter((f) => f.tipoArchivo === "BOLLA").length ?? 0,
    bollasEntrega: record.files?.filter((f) => f.tipoArchivo === "FOTO_ENTREGA").length ?? 0,
    spedizzione: record.spedizzione,
    extrasPiazzaZona: record.extrasPiazzaZona,
    salida: salidaOf(record),
    // record.stops es undefined en los resultados de listado (findRecords no trae
    // la relacion, ver RECORD_SELECT_LIST) - solo esta presente en un fetch de un
    // registro puntual (findRecordById).
    stops: record.stops?.map(({ id, orden, direccion, lat, lng }) => ({ id, orden, direccion, lat, lng })),
    ruta: {
      distanciaKm: record.rutaDistanciaKm,
      duracionMin: record.rutaDuracionMin,
      geometria: record.rutaGeometria ?? null,
    },
    horasDia: record.horasDia,
    horasNoche: record.horasNoche,
    tiempoEspera: record.tiempoEspera,
    jornada: toJornada(record),
    vehiculoHistorial: record.vehiculoHistorial ?? [],
    vehiculoFinal: record.vehiculoFinal ?? null,
    relevo: toRelevo(record),
    origen: toOrigen(record),
    traspasoHora: record.traspasoHora ?? null,
    reprogramado: toReprogramado(record),
    anulado: toAnulado(record),
    reclamoKm: toReclamoKm(record),
    aortic: Boolean(record.aortic),
    // En un viaje compacto el dato vive en el primer servicio: los demas lo muestran tambien.
    kmPago: record.kmPago ?? record.compactadoMembers?.[0]?.kmPago ?? null,
    reprogramadoDe: record.reprogramadoDe
      ? { recordId: record.reprogramadoDe.id, codigo: record.reprogramadoDe.codigo }
      : record.reprogramadoDeId
        ? { recordId: record.reprogramadoDeId, codigo: null }
        : null,
    comentarios: record.comentarios,
    kilometros: record.kilometros,
    // Km planificados contados para facturar y comparar (DHL / AB Service: los del cliente x2).
    kmFacturables: kmFacturables(record),
    kilometrosReales: record.kilometrosReales,
    diferenciaKm: computeKmDiff(record),
    precioKm: record.precioKm,
    totalKm,
    // Lo que deberia cobrarse (km facturables x precio por km) contra lo que se recibio (se carga a mano segun los
    // correos de los clientes).
    facturacion: toFacturacion(record, totalKm),
    areaC: record.areaC,
    costoEspera: record.costoEspera,
    costoTraforoFrejusBrennero: record.costoTraforoFrejusBrennero,
    // Peajes efectivos (mancatos asignados si hay, si no el valor a mano), nunca la suma de ambos.
    // "peajesManual" es lo que se escribio en el formulario del servicio.
    peajes: toTollSummary(record).total,
    peajesManual: record.peajes,
    peajesDetalle: toTollSummary(record),
    vignetta: record.vignetta,
    costoHotel: record.costoHotel,
    costoOtros: record.costoOtros,
    pagoRecibido: record.pagoRecibido,
    // Combustible efectivo (comprobantes si hay, si no el valor a mano), nunca la suma de ambos.
    // "costoCombustibleManual" es lo que se escribio en el formulario del servicio.
    costoCombustible: toFuelSummary(record).total,
    costoCombustibleManual: record.costoCombustible,
    combustible: toFuelSummary(record),
    clienteConfirmado: record.clienteConfirmado,
    total,
    appsheetSyncFallido: record.appsheetSyncFallido,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
};

// Version liviana para el dashboard del Admin: los mismos valores que toFullResponse para los campos que
// el dashboard usa (verificado comparando la pantalla con ambas versiones), sin el resto.
const toResumenResponse = (record) => {
  const { total } = computeTotals(record);
  const fuel = toFuelSummary(record);
  const peajesDetalle = toTollSummary(record);
  return {
    id: record.id,
    estado: record.estado,
    driver: record.driver,
    vehicle: record.vehicle,
    client: record.client,
    fechaServicio: record.fechaServicio,
    eta: etaVisible(record),
    etaPendiente: Boolean(record.etaPendiente),
    codigo: record.codigo,
    destinazione: record.destinazione,
    spedizzione: record.spedizzione,
    extrasPiazzaZona: record.extrasPiazzaZona,
    horasDia: record.horasDia,
    horasNoche: record.horasNoche,
    kilometros: record.kilometros,
    kmFacturables: kmFacturables(record),
    kilometrosReales: record.kilometrosReales,
    precioKm: record.precioKm,
    areaC: record.areaC,
    costoEspera: record.costoEspera,
    costoTraforoFrejusBrennero: record.costoTraforoFrejusBrennero,
    peajes: peajesDetalle.total,
    peajesDetalle,
    vignetta: record.vignetta,
    costoHotel: record.costoHotel,
    costoOtros: record.costoOtros,
    pagoRecibido: record.pagoRecibido,
    costoCombustible: fuel.total,
    combustible: fuel,
    total,
    appsheetSyncFallido: record.appsheetSyncFallido,
    createdAt: record.createdAt,
  };
};

// Vista para CHOFER: sin campos economicos, salvo "kilometros" (solo lectura, lo que se
// planifico) y "kilometrosReales" (lo que el propio chofer carga) para que pueda compararlos.
const toChoferResponse = (record) => ({
  id: record.id,
  estado: record.estado,
  aceptacionChofer: record.aceptacionChofer,
  driver: record.driver,
  vehicle: record.vehicle,
  client: record.client,
  origenApp: record.solicitud?.collegamento?.remotoNome ?? null,
  fechaServicio: record.fechaServicio,
  eta: etaVisible(record),
  etaPendiente: Boolean(record.etaPendiente),
  fechaRetiro: record.fechaRetiro,
  retiroPaqueteAt: record.retiroPaqueteAt ?? null,
  retiroConfirmadoAt: record.retiroConfirmadoAt ?? null,
  cierreSolicitado: record.cierreSolicitado ?? null,
  retiroPendiente: faltaRetiro(record),
  reprogramado: record.reprogramadoAt ? { at: record.reprogramadoAt } : null,
  anulado: record.anuladoAt ? { at: record.anuladoAt } : null,
  reclamoKm: toReclamoKm(record),
  reprogramadoDe: record.reprogramadoDe ? { recordId: record.reprogramadoDe.id, codigo: record.reprogramadoDe.codigo } : null,
  mancatos: toMancatosSummary(record.mancatos),
  faltantes: faltantesOf(record),
  compactado: record.compactado ?? null,
  circuito: record.circuito ?? null,
  descripcion: record.descripcion,
  codigo: record.codigo,
  destinazione: record.destinazione,
  ciudad: record.ciudad,
  pais: record.pais ?? null,
  aplicativo: record.aplicativo,
  spedizzione: record.spedizzione,
  extrasPiazzaZona: record.extrasPiazzaZona,
  salida: salidaOf(record),
  stops: record.stops?.map(({ id, orden, direccion, lat, lng }) => ({ id, orden, direccion, lat, lng })),
  ruta: {
    distanciaKm: record.rutaDistanciaKm,
    duracionMin: record.rutaDuracionMin,
    geometria: record.rutaGeometria ?? null,
  },
  horasDia: record.horasDia,
  horasNoche: record.horasNoche,
  tiempoEspera: record.tiempoEspera,
  jornada: toJornada(record),
  vehiculoFinal: record.vehiculoFinal ?? null,
  relevo: toRelevo(record),
  origen: toOrigen(record),
  traspasoHora: record.traspasoHora ?? null,
  comentarios: record.comentarios,
  kilometros: record.kilometros,
  // Km planificados contados (DHL / AB Service: los del cliente x2; Extras Piazza x1): lo que ve el chofer en vez del circuito.
  kmFacturables: kmFacturables(record),
  kilometrosReales: record.kilometrosReales,
  appsheetSyncFallido: record.appsheetSyncFallido,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
});

// Para Recursos Humanos: la vista del chofer sin ningun importe (tampoco el costo de cada peaje).
const toRrhhResponse = (record) => {
  const base = toChoferResponse(record);
  return { ...base, mancatos: base.mancatos?.map(({ costo: _costo, ...m }) => m) };
};

export const toResponse = (record, actor) => ({
  ...(isPrivileged(actor) ? toFullResponse(record) : isRrhhViewer(actor) ? toRrhhResponse(record) : toChoferResponse(record)),
  // La app lo usa para no dejar terminar sin la foto (depende de quien mira: solo se le pide a quien maneja el servicio).
  bollaEntregaObligatoria: exigeBollaEntrega(actor, record),
});

// El codigo es unico: si otro servicio ya lo tiene, el siguiente lleva -B, -C... null si no queda ninguno.
export const codigoLibre = async (base) => {
  const filas = await prisma.record.findMany({ where: { codigo: { startsWith: base } }, select: { codigo: true } });
  const usados = new Set(filas.map((r) => r.codigo));
  return ["", ..."BCDEFGHIJ"].map((l) => (l ? `${base}-${l}` : base)).find((c) => !usados.has(c)) ?? null;
};

// skipActiveCheck: solo para el sync de AppSheet (ver appsheetSync.service.js) - esos
// registros son historicos (servicios que ya pasaron), no una asignacion nueva, asi
// que no tiene sentido bloquear la carga porque el chofer hoy este INACTIVO. La API
// normal de creacion de registros sigue exigiendo chofer activo.
// skipDriverCheck: solo para los servicios directos del portal del cliente, que entran con el chofer "Sin asignar" (INACTIVO a proposito, ver sinAsignar.service.js).
export const createRecord = async (data, { skipActiveCheck = false, skipDriverCheck = false, actor = null } = {}) => {
  // actor=null (sync de AppSheet) no valida area: es un proceso de confianza que
  // importa historico de todas las areas, no una creacion manual desde la UI.
  if (actor && !canAccessRecordArea(actor, { spedizzione: data.spedizzione ?? null, extrasPiazzaZona: data.extrasPiazzaZona ?? null })) {
    throw new AppError("No tienes permisos para crear un registro fuera de tu area", 403);
  }

  // La oficina solo elige el chofer: sin vehiculo, el servicio nace sin matricula y la recibe cuando el chofer lo acepta.
  // Nada es obligatorio al crear: lo que falte queda con una ficha de relleno o vacio y se marca en Registros.
  const sinChofer = !data.driverId;
  if (sinChofer) data = { ...data, driverId: (await getSinAsignar()).driverId };
  if (!data.clientId) {
    const habitual = esDhlAb(data.spedizzione) ? clientePorDefecto(data, await findClients()) : null;
    data = { ...data, clientId: habitual ?? (await getSinCliente()) };
  }
  if (!data.codigo) {
    const tipo = data.spedizzione ?? "EXTRA_PIAZZA";
    // Extra Piazza: su codigo (el que se usa para cotejar los pagos) viene en el texto. Solo se inventa uno si el texto no lo trae.
    const delTexto = tipo === "EXTRA_PIAZZA" ? codigoExtraDeTexto(data.descripcion) : null;
    data = { ...data, codigo: (delTexto && (await codigoLibre(delTexto))) || `${tipo}-${Date.now()}` };
  }
  data = { ...data, descripcion: data.descripcion ?? "", stops: data.stops ?? [] };

  const sinMatricula = !data.vehicleId;
  if (sinMatricula) data = { ...data, vehicleId: (await getSinAsignar()).vehicleId };

  const { stops: direcciones, salida: salidaInput, ...rest } = data;
  // AORTIC (Medtronic critico): lo que diga el formulario o, si no dice, lo que se lea en la descripcion.
  rest.aortic = rest.aortic ?? esAortic(rest.descripcion);
  // El dia del servicio es el de la salida (Fecha retiro) o, sin ella, el de la ETA: ya no se carga aparte.
  // (El historico importado conserva la fecha que trae.)
  if (!skipActiveCheck) rest.fechaServicio = rest.fechaRetiro ?? rest.fechaServicio ?? rest.eta ?? new Date();
  if (!rest.eta) {
    rest.eta = finDelDia(rest.fechaServicio);
    rest.etaPendiente = true;
  }
  // Precio por km automatico (tarifa de DHL/AB Service, o la de la categoria del vehiculo en Extras Piazza) si la
  // oficina no escribio uno. Queda grabado en el servicio: cambiar la tarifa despues no toca los ya creados.
  // Lo que no depende una cosa de la otra se hace al mismo tiempo: chequeo del chofer, tarifa, punto de salida y paradas
  // (cada una es una consulta a la base o a Google, y antes se esperaban de a una).
  const autoPrice = async () => {
    if (rest.precioKm != null || skipActiveCheck) return;
    const vehicle = await findVehicleById(data.vehicleId);
    const precio = await precioKmAutomatico({ spedizzione: data.spedizzione, categoria: vehicle?.categoria });
    if (precio != null) rest.precioKm = precio;
  };
  const [driver, , salida, geocoded] = await Promise.all([
    skipActiveCheck || skipDriverCheck || sinChofer ? null : assertDriverActivo(data.driverId),
    autoPrice(),
    resolveSalida(salidaInput),
    geocodeStops(direcciones, data.ciudad ?? localidadEscrita(direcciones)),
  ]);
  // En DHL y AB Service la oficina solo escribe la "Entrega": la ciudad y el pais salen de esa direccion.
  if (esDhlAb(rest.spedizzione) && !rest.ciudad) {
    const ubicacion = await ubicacionDe(direcciones);
    if (ubicacion.ciudad) rest.ciudad = ubicacion.ciudad;
    if (ubicacion.pais && !rest.pais) rest.pais = ubicacion.pais;
  }
  const { stopsCreate, destinazione, rutaDistanciaKm, rutaDuracionMin, rutaGeometria, rutaCalculadaAt } =
    await buildStopsPipeline(direcciones, data.ciudad, inicioDeRuta(rest, salida), geocoded, pasosDe(data));

  // DHL: el codigo es el Shipment (el historico importado conserva el suyo).
  if (!skipActiveCheck) {
    const codigo = await codigoDesdeShipment({ spedizzione: rest.spedizzione, shipment: rest.shipment, codigoActual: rest.codigo });
    if (codigo) rest.codigo = codigo;
  }

  const record = await createRecordModel({
    ...rest,
    ...(salida ? salidaColumns(salida) : {}),
    destinazione,
    rutaDistanciaKm,
    rutaDuracionMin,
    rutaGeometria,
    rutaCalculadaAt,
    stops: { create: stopsCreate },
    estado: data.estado ?? "IN_SOSPESO",
    clienteConfirmado: data.clienteConfirmado ?? false,
    ...(actor && OPEN_STATES.includes(data.estado ?? "IN_SOSPESO") ? { aceptacionChofer: estadoAceptacionInicial(driver) } : {}),
  });

  // Los choferes suelen subir un peaje antes de que la oficina cargue el servicio: ahora que
  // existe, los mancatos "en espera" de este vehiculo se vuelven a evaluar. Se hace DESPUES de responder (revisa decenas de
  // peajes uno por uno y no cambia nada de lo que se devuelve): quien carga el servicio no tiene por que esperarlo.
  if (!sinMatricula) void rematchAssignmentsForVehicle(record.vehicleId);
  // El circuito (km con vuelta al lugar de espera) es la base del pago al chofer: se calcula apenas existe el servicio.
  void ensureCircuitSafe(record.id);

  return toFullResponse(record);
};

// "Extras Piazza" en la planilla/historico no siempre tiene spedizzione cargada (ver
// areaAccess.js) - si el usuario pide esa seccion en el export, hay
// que matchear tambien spedizzione null, no solo el string "EXTRA_PIAZZA".
export const seccionesToWhere = (secciones) => {
  if (!secciones?.length) return undefined;
  if (secciones.includes("EXTRA_PIAZZA")) {
    return { OR: [{ spedizzione: null }, { spedizzione: { in: secciones } }] };
  }
  return { spedizzione: { in: secciones } };
};

const timeToMinutes = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

// Filtra por hora de pared en Italia (no UTC crudo, ver toRomeParts), usando ETA y no
// fechaServicio - fechaServicio no lleva hora real para los registros sincronizados
// desde AppSheet (siempre queda en medianoche, ver comentario en
// appsheetSync.service.js), asi que filtrar por su hora dejaria afuera casi todo el
// historico. Soporta rango que cruza medianoche (ej. 22:00 a 06:00 de un turno
// nocturno): si fromMin > toMin se interpreta como wraparound en vez de un rango vacio.
export const matchesTimeRange = (record, fromTime, toTime) => {
  if (!fromTime && !toTime) return true;
  const { hour, minute } = toRomeParts(record.eta);
  const minutes = hour * 60 + minute;
  const fromMin = fromTime ? timeToMinutes(fromTime) : 0;
  const toMin = toTime ? timeToMinutes(toTime) : 23 * 60 + 59;
  return fromMin <= toMin ? minutes >= fromMin && minutes <= toMin : minutes >= fromMin || minutes <= toMin;
};

// Export CSV de Registros (boton "Exportar CSV" en Registros, solo OWNER/ADMIN - la
// ruta ya lo exige, pero igual se respeta el area del ADMIN como en cualquier otro
// listado). Devuelve los registros filtrados en el mismo shape de siempre
// (toFullResponse) - el archivo CSV en si se arma en el frontend, aca solo se filtra.
export const exportRecordsForActor = async (actor, filters) => {
  const { from, to, fromTime, toTime, driverId, clientId, vehicleId, secciones, zonas, estados } = filters;

  // [gte, lt) en UTC, mismo criterio que buildDateRange - "to" se trata como dia
  // inclusive (se le suma 1 dia para el limite exclusivo), no como corte a medianoche.
  const dateRange =
    from || to
      ? {
          gte: from ?? new Date(0),
          lt: to ? new Date(to.getTime() + 24 * 60 * 60 * 1000) : new Date(),
        }
      : undefined;

  const ids = await findRecordIdsForExport({
    dateRange,
    spedizzioneFilter: listFilterForActor(actor),
    driverId,
    clientId,
    vehicleId,
    seccionWhere: seccionesToWhere(secciones),
    zonaValues: zonas,
    estadoValues: estados,
  });

  // De a tandas, para no tener todo el historico leido de una vez (ver exportFullRecordsForActor).
  const out = [];
  for (const batch of chunk(ids, EXPORT_CHUNK_SIZE)) {
    const position = new Map(batch.map((id, i) => [id, i]));
    const records = (await findRecordsForExportByIds(batch)).sort((a, b) => position.get(a.id) - position.get(b.id));
    const inRange = records.filter((r) => matchesTimeRange(r, fromTime, toTime));
    await attachFaltantes(await attachFuel(inRange));
    for (const record of inRange) out.push(toResponse(record, actor));
  }
  return out;
};

export const listRecordsForActor = async (actor, dateRange) => {
  const driverId = seesAllRecords(actor) ? undefined : actor.id;
  const spedizzioneFilter = listFilterForActor(actor);
  const records = await conExtras(findRecords({ driverId, dateRange, spedizzioneFilter }));
  return records.map((record) => toResponse(record, actor));
};

// Panel de "Pendientes" de Registros: servicios en curso de HOY (hora local Europe/
// Rome, no la del servidor) - no tiene sentido traer el historico completo (miles de
// registros con la sincronizacion de AppSheet) solo para mostrar los pocos que estan
// en curso.
export const listPendingRecordsForActor = async (actor) => {
  const driverId = seesAllRecords(actor) ? undefined : actor.id;
  const [year, month, day] = romeDay()
    .split("-")
    .map(Number);
  const { gte, lt } = buildLocalDateRange(year, month, day, "Europe/Rome");
  const spedizzioneFilter = listFilterForActor(actor);
  const records = await attachFaltantes(await attachFuel(await findRecordsPending({ driverId, gte, lt, spedizzioneFilter })));
  return records.map((record) => toResponse(record, actor));
};

// Ultimo Milano / Roma de cada chofer (90 dias): la oficina lo ve primero al asignar un servicio DHL.
export const ultimosAplicativosForActor = async () => {
  const filas = await prisma.record.findMany({
    where: { aplicativo: { not: null }, estado: { not: "ANNULLATO" }, fechaServicio: { gte: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) } },
    orderBy: [{ fechaServicio: "desc" }, { eta: "desc" }],
    select: { driverId: true, aplicativo: true },
  });
  return ultimosPorChofer(filas);
};

// Servicios por asignar (sin chofer o sin vehiculo) de cualquier fecha, para el panel de arriba del Registro de la oficina. Cada Responsable ve solo los de sus areas.
export const listSinAsignarForActor = async (actor) => {
  if (!isPrivileged(actor)) return [];
  const records = await attachFaltantes(await attachFuel(await findRecordsSinAsignar({ spedizzioneFilter: listFilterForActor(actor) })));
  return records.map((record) => toResponse(record, actor));
};

const SEARCH_MIN_LENGTH = 2;

// Buscador de Registros (codigo/cliente/chofer/destino). Con menos de 2 caracteres
// devuelve vacio en vez de traer resultados poco utiles.
// Con filtros (chofer, vehiculo/targa, cliente, estado, tipo, fecha desde/hasta) se puede buscar sin texto.
const nextDay = (day) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};
const hasFilters = (f) => Boolean(f.driverId || f.vehicleId || f.clientId || f.estados?.length || f.targa || f.spedizzione || f.from || f.to || f.montoMin != null || f.montoMax != null);

export const searchRecordsForActor = async (actor, params) => {
  const { q: rawQ, ...restRaw } = typeof params === "string" ? { q: params } : (params ?? {});
  // Recursos Humanos no filtra por importe (no ve importes).
  const rest = isRrhhViewer(actor) ? { ...restRaw, montoMin: undefined, montoMax: undefined } : restRaw;
  const query = (rawQ ?? "").trim();
  const filtered = seesAllRecords(actor) && hasFilters(rest);
  if (query.length < SEARCH_MIN_LENGTH && !filtered) return { records: [], total: 0 };
  const driverId = seesAllRecords(actor) ? undefined : actor.id;
  const spedizzioneFilter = listFilterForActor(actor);
  const filters = filtered
    ? {
        driverId: rest.driverId,
        vehicleId: rest.vehicleId,
        clientId: rest.clientId,
        estados: rest.estados,
        targa: rest.targa,
        spedizzione: rest.spedizzione,
        montoMin: rest.montoMin,
        montoMax: rest.montoMax,
        dateRange: {
          gte: rest.from ? romeLocalToDate(rest.from, "00:00") : undefined,
          lt: rest.to ? romeLocalToDate(nextDay(rest.to), "00:00") : undefined,
        },
      }
    : undefined;
  const { records: found, total } = await searchRecords({
    q: query.length >= SEARCH_MIN_LENGTH ? query : undefined,
    driverId,
    spedizzioneFilter,
    filters,
    filtered,
  });
  const records = await attachFaltantes(await attachFuel(found));
  return { records: records.map((record) => toResponse(record, actor)), total };
};

// Version liviana (id/fechaServicio/estado) para armar el acordeon de dias del
// mes sin traer stops/ruta/economico de cada registro. No hay datos sensibles
// aca, asi que no hace falta distinguir toFullResponse/toChoferResponse.
// Dashboard del Admin: solo OWNER/ADMIN (el chofer usa el listado normal, que ya es chico).
export const listRecordsResumenForActor = async (actor, dateRange) => {
  if (!isPrivileged(actor)) return listRecordsForActor(actor, dateRange);
  // Con attachFaltantes (peajes por tramo y viajes compactados) cada servicio lleva su peaje estimado, igual que en el listado completo: sin esto el
  // dashboard (Costos operativos y ganancia) solo sumaba los mancatos y no el respaldo estimado.
  const records = await conExtras(findRecordsResumen({ dateRange, spedizzioneFilter: listFilterForActor(actor) }));
  return records.map(toResumenResponse);
};

export const listRecordsSummaryForActor = async (actor, dateRange) => {
  const driverId = seesAllRecords(actor) ? undefined : actor.id;
  const spedizzioneFilter = listFilterForActor(actor);
  // Cada fila lleva "faltante": true si ese servicio terminado tiene algo sin subir (la lista marca el dia).
  const records = await conExtras(findRecordsSummary({ driverId, dateRange, spedizzioneFilter }));
  return records.map(({ vehicle, vehicleId, rutaDistanciaKm, sinPeajeIda, sinPeajeVuelta, sinCombustible, faltantesExcepcion, fuelSum, fuelCount, mancatoSum, mancatoCount, faltantesCounts, faltantesDay, compactado, compactadoMembers, faltantesGrupo, faltantesMiembro, ...row }) => ({
    ...row,
    compactado: compactado ? { id: compactado.id, orden: compactado.orden, total: compactado.total, principal: compactado.principal } : null,
    faltante:
      computeFaltantes(
        { ...row, vehicle, vehicleId, rutaDistanciaKm, sinPeajeIda, sinPeajeVuelta, sinCombustible, faltantesExcepcion, fuelCount, faltantesGrupo, faltantesMiembro },
        faltantesCounts,
        faltantesDay
      ).pendientes > 0,
  }));
};

// El chofer confirma que ya tiene el paquete: la foto de la bolla de retiro es obligatoria y va en la misma peticion. El servicio
// pasa a "En camino" (no a "Retirado", que el sistema trata como servicio terminado).
// La posicion del celular que la app manda con el retiro, solo si el chofer autorizo el GPS de respaldo. Sirve para la llegada estimada
// cuando el GPS del vehiculo no reporta; no se guarda.
const MAX_PRECISION_RETIRO_M = 500;
export const posicionDeRetiro = (actor, body) => {
  if (!env.GPS_RESPALDO_ENABLED || !actor.gpsRespaldoPermitido) return null;
  const leida = posicionRetiroSchema.safeParse(body ?? {});
  if (!leida.success || (leida.data.accuracy ?? 0) > MAX_PRECISION_RETIRO_M) return null;
  return { lat: leida.data.lat, lng: leida.data.lng };
};

export const confirmarRetiroForActor = async (actor, id, file, body) => {
  if (!file) throw new AppError("La foto de la bolla de retiro es obligatoria", 400);
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  if (record.driverId !== actor.id) throw new AppError("El servicio no está asignado a ti", 403);
  if (!OPEN_STATES.includes(record.estado)) throw new AppError("El servicio ya está cerrado", 409);
  assertChoferConfirmado(actor, record);
  if (record.retiroConfirmadoAt) return getRecordByIdForActor(actor, id);

  await createFileForRecord(actor, id, "BOLLA", file);
  const ahora = new Date();
  const salida = salidaAlConfirmar(record, ahora);
  await updateRecordById(id, { retiroConfirmadoAt: ahora, ...(record.retiroPaqueteAt ? {} : { retiroPaqueteAt: ahora }), ...salida });
  if (salida.fechaRetiro) void rematchAssignmentsForVehicle(record.vehicleId);
  // Desde SOLO_ENTREGADO_DESDE la foto del retiro deja el servicio "Retirado"; antes pasaba a "En camino".
  const actualizado =
    record.estado === "IN_SOSPESO"
      ? await updateRecordForActor(actor, id, { estado: soloEntregado(record.fechaServicio) ? "RITIRATO" : "IN_CONSEGNA" })
      : await getRecordByIdForActor(actor, id);
  const posicionCelular = posicionDeRetiro(actor, body);
  void avisarLlegadaEstimada(id, () => estimarLlegada(id, { posicionCelular }));
  return actualizado;
};

export const getRecordByIdForActor = async (actor, id) => {
  const record = await findRecordById(id);
  if (!record) {
    throw new AppError("Registro no encontrado", 404);
  }
  assertAccess(actor, record);
  // Circuito planificado (lugar de espera -> retiro -> paradas -> lugar de espera) para validar los km: se calcula la
  // primera vez y cuando cambian las paradas.
  if (viajesAplican(record.fechaServicio)) {
    const circuito = await ensureCircuitSafe(id);
    // Un servicio recibido en un viaje con un anulado muestra solo su tramo (desde donde el chofer ya estaba), no el circuito entero.
    if (circuito) record.circuito = circuitoDeServicio(record, circuito);
  }
  await attachFaltantes([record]);
  return toResponse(record, actor);
};

// Un servicio dentro de un viaje compacto no se edita suelto:
//  - Los km reales son los de TODO el viaje (se cargan al terminarlo y se reparten, o los reparte la oficina):
//    cambiar los de un solo servicio descuadraria el total y el reparto.
//  - El chofer mueve el estado de todo el viaje junto (en camino, retirado...) y lo entrega terminando el viaje.
//    La oficina si puede mover un servicio solo (anularlo, reprogramarlo).
// Devuelve el payload sin los km repetidos y, si hay que mover todo el viaje de estado, el estado nuevo.
const applyViajeRules = (actor, record, payload) => {
  if (!record.compactadoId || !viajesAplican(record.fechaServicio)) return { payload, estadoViaje: null };
  let next = payload;
  if ("kilometrosReales" in next) {
    const { kilometrosReales, ...rest } = next;
    if (kilometrosReales != null && Number(kilometrosReales) !== (record.kilometrosReales ?? null)) {
      throw new AppError(
        "Este servicio va en un viaje compacto: los km reales se cargan para todo el viaje (al terminarlo, o con \"Ajustar reparto de km\" en la oficina)",
        409
      );
    }
    next = rest;
  }
  let estadoViaje = null;
  if (!isPrivileged(actor) && "estado" in next && next.estado !== record.estado) {
    if (!OPEN_STATES.includes(next.estado) || !OPEN_STATES.includes(record.estado)) {
      throw new AppError("Los servicios de un viaje compacto se entregan todos juntos al terminar el viaje (\"Terminar viaje\")", 409);
    }
    estadoViaje = next.estado;
  }
  return { payload: next, estadoViaje };
};

const HOURS_TOTAL_FIELDS = ["horasDia", "horasNoche", "tiempoEspera"];

// Cargar los totales de horas directamente (formulario viejo / app instalada sin actualizar)
// sigue funcionando, pero pasa por la misma aprobacion que el flujo nuevo:
//  - un chofer las deja PENDIENTES (o se ignoran si ya estan aprobadas);
//  - la oficina las deja APROBADAS (ella es quien aprueba).
// Solo cuenta si el valor realmente cambio: el formulario reenvia todos los campos en cada
// guardado y editar un comentario no debe aprobar horas que nadie reviso.
const applyHoursApprovalRules = (actor, record, payload) => {
  const changed = HOURS_TOTAL_FIELDS.filter((key) => key in payload && payload[key] !== record[key]);
  if (changed.length === 0) return payload;

  if (isPrivileged(actor)) {
    return {
      ...payload,
      horasEstado: "APROBADAS",
      horasRevisadasAt: new Date(),
      horasRevisadaPorId: actor.id,
    };
  }

  if (record.horasEstado === "APROBADAS") {
    return Object.fromEntries(Object.entries(payload).filter(([key]) => !HOURS_TOTAL_FIELDS.includes(key)));
  }
  return {
    ...payload,
    horasEstado: "PENDIENTE",
    horasEnviadasAt: new Date(),
    horasNota: null,
    horasDeclaradas: Object.fromEntries(
      HOURS_TOTAL_FIELDS.map((key) => [key, key in payload ? payload[key] : (record[key] ?? null)])
    ),
  };
};

// Solo las declaraciones de peajes/carburante (ver utils/faltantes.js): sin la sincronizacion con AppSheet ni el
// rematch de peajes que hace el PATCH completo, porque no cambian nada de eso.
export const updateDeclaracionesForActor = async (actor, id, data) => {
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  assertAccess(actor, record);
  assertChoferConfirmado(actor, record);
  const updated = await updateRecordById(id, data);
  // Si cambio lo que declaro sobre los peajes, la ruta del circuito se calcula de nuevo (con o sin peaje) sin hacer esperar al chofer.
  if ("sinPeajeIda" in data || "sinPeajeVuelta" in data) ensureCircuitSafe(id);
  await attachFaltantes([updated]);
  return toResponse(updated, actor);
};

// Excepcion de la oficina: al servicio no se le exige nada mas (peajes ni combustible), con un motivo obligatorio.
export const setFaltantesExcepcionForActor = async (actor, id, { aplicar, nota }) => {
  if (!isPrivileged(actor)) throw new AppError("No tienes permisos para realizar esta accion", 403);
  const record = await findRecordById(id);
  if (!record) throw new AppError("Registro no encontrado", 404);
  assertAccess(actor, record);
  const data = aplicar
    ? {
        faltantesExcepcion: true,
        faltantesExcepcionNota: nota,
        faltantesExcepcionPor: `${actor.nombre} ${actor.apellido}`.trim(),
        faltantesExcepcionAt: new Date(),
      }
    : { faltantesExcepcion: false, faltantesExcepcionNota: null, faltantesExcepcionPor: null, faltantesExcepcionAt: null };
  const updated = await updateRecordById(id, data);
  await attachFaltantes([updated]);
  return toResponse(updated, actor);
};

// Cambia las paradas de un servicio ya creado y recalcula ruta y circuito (correccion de los giros, ver giro.service.js). "salida" solo se usa si
// el servicio no tenia una; si no se encuentra en el mapa, se deja sin salida.
export const rehacerParadas = async (record, { paradas, salida = null }) => {
  const nueva = record.salidaLat == null && salida ? await resolveSalida(salida).catch(() => null) : null;
  const conSalida = nueva ? { ...record, ...salidaColumns(nueva) } : record;
  const inicio = conSalida.salidaLat != null ? { direccion: conSalida.salidaDireccion, lat: conSalida.salidaLat, lng: conSalida.salidaLng } : null;
  const { stopsCreate, ...ruta } = await buildStopsPipeline(paradas, undefined, inicioDeRuta(conSalida, inicio), null, pasosDe(record));
  await prisma.record.update({ where: { id: record.id }, data: { ...(nueva ? salidaColumns(nueva) : {}), ...ruta, stops: { deleteMany: {}, create: stopsCreate } } });
  void ensureCircuitSafe(record.id, { force: true });
};

export const updateRecordForActor = async (actor, id, data, { confirmarVehiculo = false } = {}) => {
  const record = confirmarVehiculo ? await cargaAsignacionChofer(actor, id) : await findRecordById(id);
  if (!record) {
    throw new AppError("Registro no encontrado", 404);
  }
  assertAccess(actor, record);

  if (
    actor.cargo === "ADMIN" &&
    ("spedizzione" in data || "extrasPiazzaZona" in data) &&
    !canAccessRecordArea(actor, {
      spedizzione: "spedizzione" in data ? data.spedizzione : record.spedizzione,
      extrasPiazzaZona: "extrasPiazzaZona" in data ? data.extrasPiazzaZona : record.extrasPiazzaZona,
    })
  ) {
    throw new AppError("No tienes permisos para mover este registro fuera de tu area", 403);
  }

  let vehiculoAceptado = null;
  if (confirmarVehiculo) {
    if (record.aceptacionChofer === "CONFIRMADA" && (!data.vehicleId || record.vehicleId === data.vehicleId)) {
      void sincronizzaSicuro({ recordId: id });
      return toResponse(record, actor);
    }
    if (!requiereConfirmacionChofer(record)) throw new AppError("El servicio no está pendiente de aceptación", 409);
    // La matricula es la que el chofer declaro al entrar; si elige otra al aceptar, pasa a ser la suya.
    const actual = await vehiculoActualDe(record.driverId);
    const vehicleId = data.vehicleId ?? actual?.id;
    if (!vehicleId) throw new AppError("Indica con qué vehículo harás el servicio", 400);
    vehiculoAceptado =
      actual?.id === vehicleId
        ? actual
        : await prisma.vehiculo.findFirst({ where: { id: vehicleId, ...flotaDisponible }, select: { id: true, targa: true, modelo: true } });
    if (!vehiculoAceptado) throw new AppError("El vehículo ya no está disponible", 409);
    if (actual?.id !== vehicleId) await declararVehiculo(actor, { vehicleId, continuar: false });
    data = {
      ...(vehicleId !== record.vehicleId ? { vehicleId } : {}),
      aceptacionChofer: "CONFIRMADA",
      aceptadoChoferAt: new Date(),
      ...(record.solicitud?.recordRemotoId && record.estado === "IN_SOSPESO" ? { estado: "IN_CONSEGNA" } : {}),
    };
  } else {
    assertChoferConfirmado(actor, record);
  }

  // El chofer no puede darlo por terminado sin haber confirmado el retiro.
  if (actor.cargo === "CHOFER" && data.estado !== record.estado && ["CONSEGNATO", "RITIRATO"].includes(data.estado) && faltaRetiro(record)) {
    throw new AppError("Confirma primero el retiro con la foto de la bolla", 409);
  }
  if (actor.cargo === "CHOFER" && data.estado === "CONSEGNATO" && record.estado !== "CONSEGNATO") await assertBollaEntrega(actor, [record]);

  let payload = data;

  // DHL: si cambia el Shipment, el codigo lo sigue (salvo que se escriba un codigo a mano en el mismo cambio).
  if (isPrivileged(actor) && "shipment" in payload && !("codigo" in payload)) {
    const codigo = await codigoDesdeShipment({
      spedizzione: "spedizzione" in payload ? payload.spedizzione : record.spedizzione,
      shipment: payload.shipment,
      codigoActual: record.codigo,
      shipmentActual: record.shipment,
      id: record.id,
    });
    if (codigo) payload = { ...payload, codigo };
  }

  if (isPrivileged(actor) && payload.vehiculoFinalId && payload.vehiculoFinalId === (payload.vehicleId ?? record.vehicleId)) {
    throw new AppError("El furgon con el que termino debe ser distinto al furgon del servicio", 400);
  }

  if (isPrivileged(actor)) {
    // Solo al cambiar de chofer: un servicio "Sin asignar" se tiene que poder completar sin elegir chofer todavia.
    if (payload.driverId && payload.driverId !== record.driverId) {
      const driver = await assertDriverActivo(payload.driverId);
      payload = { ...payload, retiroConfirmadoAt: null, aceptadoChoferAt: null, aceptacionChofer: OPEN_STATES.includes(payload.estado ?? record.estado) ? estadoAceptacionInicial(driver) : null };
      // Todavia no salio: la matricula del chofer anterior no se le pasa al nuevo.
      if (record.estado === "IN_SOSPESO" && (!payload.vehicleId || payload.vehicleId === record.vehicleId)) {
        payload = { ...payload, vehicleId: (await getSinAsignar()).vehicleId, vehiculoFinalId: null };
      }
    }

    // "salida": undefined = no se toca, null = vuelve al deposito, objeto = nueva salida.
    let salidaChange;
    if ("salida" in payload) {
      const { salida: salidaInput, ...withoutSalida } = payload;
      payload = withoutSalida;
      salidaChange = salidaInput === null ? null : await resolveSalida(salidaInput);
    }
    const currentSalida = salidaOf(record);
    const nextSalida = salidaChange === undefined ? currentSalida : (salidaChange ?? salidaOf({ ...record, salidaLat: null, salidaLng: null }));
    const salidaMoved =
      salidaChange !== undefined &&
      (nextSalida?.lat !== currentSalida?.lat || nextSalida?.lng !== currentSalida?.lng);
    // Marcar o desmarcar "pasa por Brennero" / "pasa por Frejus" cambia la ruta aunque la salida y las paradas sigan igual.
    const nextPasaPorBrennero = payload.pasaPorBrennero ?? record.pasaPorBrennero;
    const nextPasaPorFrejus = payload.pasaPorFrejus ?? record.pasaPorFrejus;
    const nextPasos = pasosDe({ pasaPorBrennero: nextPasaPorBrennero, pasaPorFrejus: nextPasaPorFrejus });
    const brenneroMoved = nextPasaPorBrennero !== record.pasaPorBrennero || nextPasaPorFrejus !== record.pasaPorFrejus;

    if (payload.stops) {
      const { stops: direcciones, ...rest } = payload;
      if (stopsUnchanged(record.stops, direcciones)) {
        payload = rest;
      } else {
        const { stopsCreate, destinazione, rutaDistanciaKm, rutaDuracionMin, rutaGeometria, rutaCalculadaAt } =
          await buildStopsPipeline(direcciones, payload.ciudad ?? localidadEscrita(direcciones) ?? record.ciudad, inicioDeRuta(record, salidaChange === undefined ? record.salidaLat != null ? currentSalida : null : salidaChange), null, nextPasos);
        // Cambio el destino sin escribir ciudad: se toma la de la nueva direccion.
        const ubicacion = esDhlAb(rest.spedizzione ?? record.spedizzione) && !("ciudad" in rest) ? await ubicacionDe(direcciones) : {};
        payload = {
          ...rest,
          ...(ubicacion.ciudad ? { ciudad: ubicacion.ciudad } : {}),
          destinazione,
          rutaDistanciaKm,
          rutaDuracionMin,
          rutaGeometria,
          rutaCalculadaAt,
          stops: { deleteMany: {}, create: stopsCreate },
        };
      }
    }

    if (salidaChange !== undefined || brenneroMoved) {
      if (salidaChange !== undefined) payload = { ...payload, ...salidaColumns(salidaChange) };
      // La salida cambio pero las paradas no: se recalcula la ruta con las paradas ya ubicadas.
      if ((salidaMoved || brenneroMoved) && !("rutaDistanciaKm" in payload)) {
        const placed = record.stops.filter((s) => s.lat != null && s.lng != null);
        if (placed.length > 0) {
          const ruta = await calculateRoute(routePoints(inicioDeRuta(record, nextSalida) ?? placed[0], placed, nextPasos));
          payload = {
            ...payload,
            rutaDistanciaKm: ruta?.distanciaKm ?? null,
            rutaDuracionMin: ruta?.duracionMin ?? null,
            rutaGeometria: ruta?.geometria ?? null,
            rutaCalculadaAt: ruta ? new Date() : null,
          };
        }
      }
    }
  } else if (confirmarVehiculo) {
    payload = data;
  } else {
    payload = Object.fromEntries(
      Object.entries(data).filter(([key]) => SELF_EDITABLE_FIELDS.includes(key))
    );
  }

  // "choferRelevoId" no es una columna: crea, cambia o quita el segundo tramo del servicio. Va antes de
  // guardar para que un conflicto (ej. el relevo ya cargo horas) no deje el servicio a medias.
  let traspasoTocado = false;
  if (isPrivileged(actor) && ("choferRelevoId" in payload || "traspasoLugar" in payload)) {
    const hasRelevo = "choferRelevoId" in payload;
    const hasLugar = "traspasoLugar" in payload;
    const { choferRelevoId, traspasoLugar, ...rest } = payload;
    payload = rest;
    await syncRelevoForRecord(
      record,
      hasRelevo ? choferRelevoId : (record.continuaciones?.[0]?.driverId ?? null),
      payload.driverId ?? record.driverId,
      hasLugar ? traspasoLugar : undefined
    );
    traspasoTocado = true;
  }

  if (isPrivileged(actor) && payload.eta) payload = { ...payload, etaPendiente: false };
  else if (isPrivileged(actor) && record.etaPendiente && payload.fechaRetiro) payload = { ...payload, eta: finDelDia(payload.fechaRetiro) };

  // El dia del servicio sigue a la salida (Fecha retiro) o, sin ella, a la ETA. No se edita aparte.
  if (isPrivileged(actor) && ("fechaRetiro" in payload || "eta" in payload || "fechaServicio" in payload)) {
    const { fechaServicio: _ignorada, ...sinFecha } = payload;
    const retiro = "fechaRetiro" in payload ? payload.fechaRetiro : record.fechaRetiro;
    const derivada = retiro ?? payload.eta ?? record.eta;
    // Solo desde el corte de las funciones nuevas: el historico viejo no se mueve de dia al corregirle una hora.
    payload = viajesAplican(record.fechaServicio) || viajesAplican(derivada) ? { ...sinFecha, fechaServicio: derivada } : payload;
  }

  // Si cambia el vehiculo (otra categoria) o el tipo de servicio y el precio por km era el automatico, se recalcula.
  if ((isPrivileged(actor) || confirmarVehiculo) && !("precioKm" in payload) && ("vehicleId" in payload || "spedizzione" in payload)) {
    const previo = await precioKmAutomatico({ spedizzione: record.spedizzione, categoria: record.vehicle?.categoria });
    if (record.precioKm == null || record.precioKm === previo) {
      const vehicle = "vehicleId" in payload ? await findVehicleById(payload.vehicleId) : record.vehicle;
      const nuevo = await precioKmAutomatico({
        spedizzione: "spedizzione" in payload ? payload.spedizzione : record.spedizzione,
        categoria: vehicle?.categoria,
      });
      if (nuevo != null) payload = { ...payload, precioKm: nuevo };
    }
  }

  // Si la oficina cambia la descripcion y no toca el interruptor AORTIC, se vuelve a detectar en el texto nuevo.
  if (isPrivileged(actor) && "descripcion" in payload && !("aortic" in payload)) payload = { ...payload, aortic: esAortic(payload.descripcion) };

  // Sacar un servicio del estado Anulado deshace la anulacion con km: vuelven los km que tenia.
  if (record.anuladoAt && payload.estado && payload.estado !== "ANNULLATO") {
    payload = {
      ...payload,
      anuladoAt: null,
      anulacion: Prisma.DbNull,
      ...(!("kilometros" in payload) && record.anulacion?.kilometrosOriginales !== undefined ? { kilometros: record.anulacion.kilometrosOriginales } : {}),
    };
  }

  const viaje = confirmarVehiculo ? { payload, estadoViaje: null } : applyViajeRules(actor, record, payload);
  payload = sinAceptacionSiCerrado(record, applyHoursApprovalRules(actor, record, viaje.payload));

  const updated = confirmarVehiculo
    ? await guardarAsignacionChofer(record, payload)
    : await updateRecordById(id, payload);
  if (viaje.estadoViaje) await setGroupOpenEstado(record.compactadoId, viaje.estadoViaje);
  // Anulado o reprogramado a mano con el servicio ya empezado: el chofer declara sus km (cuentan al aprobarlos). Y al reves, se retira el pedido.
  const cortado = ESTADOS_CORTADOS.includes(updated.estado);
  const estabaCortado = ESTADOS_CORTADOS.includes(record.estado);
  if (cortado && !estabaCortado) await abrirReclamoSiCorresponde(record, { tipo: updated.estado === "ANNULLATO" ? "ANULADO" : "REPROGRAMADO", origen: "OFICINA" });
  if (!cortado && estabaCortado) await cerrarReclamo(id);
  if (confirmarVehiculo) {
    await anotarVehiculo({ recordId: id, evento: EVENTOS_VEHICULO.RETIRO, vehiculo: vehiculoAceptado, driver: actor });
  } else if (!isPrivileged(actor) && payload.estado === "CONSEGNATO" && record.estado !== "CONSEGNATO") {
    for (const vehicleId of await registrarEntrega(actor, [id])) void rematchAssignmentsForVehicle(vehicleId);
  } else if (isPrivileged(actor) && record.driverId === updated.driverId) {
    // La oficina corrigio a mano la matricula: queda quien lo hizo.
    for (const campo of ["vehicle", "vehiculoFinal"]) {
      if (updated[campo]?.targa && updated[campo].targa !== record[campo]?.targa) {
        await anotarVehiculo({ recordId: id, evento: EVENTOS_VEHICULO.CORRECCION, vehiculo: updated[campo], driver: updated.driver, autor: actor });
      }
    }
  }
  // Si el servicio vino de una app conectada (App Piazza), se le avisa el cambio de estado, chofer, vehiculo o Milano/Roma (solo manda si algo cambio).
  if (confirmarVehiculo || updated.estado !== record.estado || updated.driverId !== record.driverId || updated.vehicleId !== record.vehicleId || updated.aplicativo !== record.aplicativo) void sincronizzaSicuro({ recordId: id });
  if (viaje.estadoViaje) void sincronizzaAperti();

  // Al cerrar el servicio (Entregado) se compara el recorrido real del vehiculo con el plan y se guarda el resumen (en segundo plano).
  if (payload.estado === "CONSEGNATO" && record.estado !== "CONSEGNATO") void computeRecorridoSafe(id);

  // Cambiar cuando sale el servicio, su ETA, el vehiculo, el estado o las paradas (ruta) puede
  // cambiar a que servicio pertenece un peaje.
  if (RELEVANT_FOR_MATCHING.some((key) => key in payload)) {
    // Despues de responder: no cambia lo que se devuelve y revisa los peajes uno por uno.
    void (async () => {
      // Cambio de vehiculo: los peajes de otra targa que tenia asignados (aunque la oficina los hubiera fijado a mano) se sueltan.
      if (updated.vehicleId !== record.vehicleId || updated.vehiculoFinalId !== record.vehiculoFinalId) {
        await releaseMancatosOutsideVehicles(id, [updated.vehicleId, updated.vehiculoFinalId].filter(Boolean)).catch((err) =>
          console.error("No se pudieron soltar los peajes de otra targa:", err.message)
        );
      }
      await rematchAssignmentsForVehicle(record.vehicleId);
      if (updated.vehicleId !== record.vehicleId) await rematchAssignmentsForVehicle(updated.vehicleId);
      // Furgon con el que termino (si cambio de furgon): sus peajes y su combustible tambien pertenecen a este servicio.
      for (const finalId of new Set([record.vehiculoFinalId, updated.vehiculoFinalId].filter(Boolean))) {
        await rematchAssignmentsForVehicle(finalId);
      }
    })();
  }

  // Marcar o desmarcar "pasa por Brennero" / "pasa por Frejus": el circuito (ida y vuelta de los mapas) se calcula de nuevo en segundo plano.
  if (updated.pasaPorBrennero !== record.pasaPorBrennero || updated.pasaPorFrejus !== record.pasaPorFrejus) void ensureCircuitSafe(id);

  // Entrar o salir de Anulado cambia las paradas del viaje compacto.
  if ((updated.estado === "ANNULLATO") !== (record.estado === "ANNULLATO")) void recalcularViajes([id]);

  // Traspaso cargado por la oficina: la app conectada ve quien lo lleva ahora, y si ya estaba entregado se le vuelve a avisar al cliente.
  if (traspasoTocado) {
    if (data.choferRelevoId && record.estado === "CONSEGNATO" && !record.continuaciones?.length) await reabrirAvisos(id);
    void sincronizzaSicuro({ recordId: id });
  }

  // Traspaso entre choferes: cada uno tiene su propio circuito (su base -> traspaso -> su base); se recalculan los dos.
  if (traspasoTocado || (updated.driverId !== record.driverId && (record.continuaciones?.length || record.servicioOrigenId))) {
    void (async () => {
      await ensureCircuitSafe(id, { force: true });
      const continuacionId = (await findRecordById(id))?.continuaciones?.[0]?.id;
      if (continuacionId) await ensureCircuitSafe(continuacionId, { force: true });
    })();
  }

  // Lo que cambia la oficina y el cliente puede ver queda en el historial del servicio.
  if (isPrivileged(actor)) void registrarCambiosOficina({ before: record, after: updated, actor });

  await attachFaltantes([updated]);
  return toResponse(updated, actor);
};

// Ruta en vivo desde la posicion GPS actual del chofer hasta la parada final del
// servicio (no desde el deposito), a demanda: solo se llama cuando el OWNER/ADMIN
// tiene este servicio abierto/seleccionado en el mapa, no en cada refresco de posiciones
// para todos los servicios activos (eso saldria caro corriendolo cada 20s de mas).
// Best-effort: si el servicio ya no esta en camino, la ubicacion del chofer no esta
// fresca, o no hay parada geocodificada, se devuelve null y el mapa muestra "no disponible".
export const getLiveEtaForRecord = async (actor, id) => {
  const record = await findRecordById(id);
  if (!record) {
    throw new AppError("Registro no encontrado", 404);
  }
  assertAccess(actor, record);
  if (record.estado !== "IN_CONSEGNA") return null;

  // Posicion de origen: el GPS del vehiculo del servicio (o, si no tiene, el asignado al
  // chofer) - Velocity Fleet. La del celular del chofer solo si esta habilitada
  // (PHONE_LOCATION_ENABLED) y no hay del vehiculo.
  let origin = null;
  const driverUser = await findUserById(record.driverId);
  const targa = record.vehicle?.targa ?? driverUser?.vehiculoAsignado?.targa;
  const vehiclePosition = await getFreshVehiclePositionByTarga(targa);
  if (vehiclePosition) {
    origin = { lat: vehiclePosition.lat, lng: vehiclePosition.lng };
  } else if (env.PHONE_LOCATION_ENABLED) {
    const driver = await findUserLocationById(record.driverId);
    const staleSince = new Date(Date.now() - LOCATION_FRESH_MINUTES * 60 * 1000);
    if (driver?.ubicacionLat != null && driver.ubicacionLng != null && driver.ubicacionActualizada >= staleSince) {
      origin = { lat: driver.ubicacionLat, lng: driver.ubicacionLng };
    }
  }
  if (!origin) return null;

  const finalStop = record.stops[record.stops.length - 1];
  if (!finalStop || finalStop.lat == null || finalStop.lng == null) return null;

  const ruta = await calculateRoute([origin, { lat: finalStop.lat, lng: finalStop.lng }]);
  if (!ruta) return null;

  return { distanciaKm: ruta.distanciaKm, duracionMin: ruta.duracionMin, geometria: ruta.geometria };
};

export const deleteRecord = async (actor, id) => {
  const record = await findRecordById(id);
  if (!record) {
    throw new AppError("Registro no encontrado", 404);
  }
  assertAccess(actor, record);

  await purgeFilesForRecord(id);
  // Las continuaciones de un traspaso se borran con el original (cascada): sus archivos tambien.
  for (const next of record.continuaciones ?? []) await purgeFilesForRecord(next.id);
  // Los peajes asignados a este servicio vuelven a esperar uno (y se re-evaluan sin el).
  await releaseMancatosOfRecord(id);
  await releaseCombustiblesOfRecord(id);
  // La solicitud del cliente que origino este servicio se borra con el (el cliente deja de verla).
  await deleteSolicitudesOfRecord(id);
  await deleteRecordById(id);
  void rematchAssignmentsForVehicle(record.vehicleId);
};
