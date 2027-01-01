import { prisma } from "../config/prisma.js";
import { romeDay } from "../utils/romeTime.js";
import { SIN_ASIGNAR_CORREO } from "../constants/sinAsignar.js";

const PERSON = { select: { id: true, nombre: true, apellido: true } };

// Traspaso entre choferes (ver Record.servicioOrigenId en schema.prisma): el segundo tramo de un
// servicio y, del lado de la continuacion, el servicio del que viene.
const TRASPASO_SELECT = {
  continuaciones: {
    select: {
      id: true,
      codigo: true,
      estado: true,
      driverId: true,
      traspasoHora: true,
      traspasoLugar: true,
      traspasoDesde: true,
      horasEstado: true,
      horaInicioReal: true,
      driver: PERSON,
    },
  },
  servicioOrigen: {
    select: {
      id: true,
      codigo: true,
      driverId: true,
      fechaServicio: true,
      fechaRetiro: true,
      horaInicioReal: true,
      horaFinReal: true,
      driver: PERSON,
    },
  },
};

// Reprogramacion (ver Record.reprogramadoAt): el servicio del que viene uno reprogramado. El servicio nuevo del lado del
// original sale del JSON "reprogramacion".
const REPROGRAMACION_SELECT = {
  reprogramadoDe: { select: { id: true, codigo: true } },
};

const RECORD_INCLUDE = {
  vehiculoHistorial: { orderBy: { fecha: "asc" } },
  ...TRASPASO_SELECT,
  ...REPROGRAMACION_SELECT,
  driver: { select: { id: true, nombre: true, apellido: true } },
  vehicle: { select: { id: true, targa: true, modelo: true, categoria: true } },
  vehiculoFinal: { select: { id: true, targa: true, modelo: true } },
  client: { select: { id: true, nombre: true } },
  files: { where: { tipoArchivo: { in: ["BOLLA", "FOTO_ENTREGA"] } }, select: { id: true, tipoArchivo: true } },
  // Si el servicio vino de una app conectada (App Piazza): de que empresa (insignia "Da ..." en el detalle).
  solicitud: { select: { recordRemotoId: true, collegamento: { select: { remotoNome: true } } } },
  stops: { orderBy: { orden: "asc" } },
  // Comprobantes de combustible asignados a este servicio (ver utils/fuelCost.js).
  combustibles: {
    orderBy: { fechaHora: "asc" },
    select: { id: true, monto: true, fechaHora: true, metodo: true, asignacion: true },
  },
  // Peajes (mancato pagamento) que el sistema asigno a este servicio.
  mancatos: {
    orderBy: { fechaHoraTransito: "asc" },
    select: {
      id: true,
      numero: true,
      fechaHoraTransito: true,
      tramo: true,
      asignacion: true,
      costo: true,
      pagado: true,
    },
  },
};

const RECORD_RELATIONS_SELECT = {
  driver: { select: { id: true, nombre: true, apellido: true } },
  vehicle: { select: { id: true, targa: true, modelo: true, categoria: true } },
  vehiculoFinal: { select: { id: true, targa: true, modelo: true } },
  client: { select: { id: true, nombre: true } },
};

// Lista liviana para findMany: sin "stops" (lat/lng de cada parada) ni
// "rutaGeometria" (el poligono de la ruta, ~10-20KB por registro en promedio).
// Ambos solo hacen falta cuando se abre UN servicio puntual (detalle o mapa con
// ese servicio seleccionado -ver getRecordRequest en el frontend-), no en cada
// listado/polling de todos los registros (dashboard, notificaciones, mapa cada
// 20s). Sin esto, ese poligono viaja completo desde Neon en cada uno de esos
// pedidos aunque nadie lo este mirando - la diferencia es de KBs a MBs por pedido.
const RECORD_SELECT_LIST = {
  id: true,
  aceptacionChofer: true,
  estado: true,
  // Si vino de una app conectada (App Piazza): de que empresa, para la insignia "Da ..." tambien en la lista.
  solicitud: { select: { collegamento: { select: { remotoNome: true } } } },
  driverId: true,
  vehicleId: true,
  clientId: true,
  ...RECORD_RELATIONS_SELECT,
  fechaServicio: true,
  eta: true,
  etaPendiente: true,
  fechaRetiro: true,
  servicioOrigenId: true,
  traspasoHora: true,
  ...TRASPASO_SELECT,
  reprogramadoAt: true,
  reprogramacion: true,
  anuladoAt: true,
  anulacion: true,
  kmPago: true,
  reprogramadoDeId: true,
  descripcion: true,
  aortic: true,
  codigo: true,
  destinazione: true,
  ciudad: true,
  pais: true,
  aplicativo: true,
  shipment: true,
  orderNumero: true,
  tipoPedido: true,
  mercePesoKg: true,
  merceDimensiones: true,
  merceBultos: true,
  // Cuantas fotos de la bolla hay (columna "Bolla" de Registros).
  files: { where: { tipoArchivo: { in: ["BOLLA", "FOTO_ENTREGA"] } }, select: { id: true, tipoArchivo: true } },
  spedizzione: true,
  extrasPiazzaZona: true,
  origenExternoId: true,
  appsheetSyncFallido: true,
  salidaDireccion: true,
  salidaLat: true,
  salidaLng: true,
  rutaDistanciaKm: true,
  rutaDuracionMin: true,
  rutaCalculadaAt: true,
  horasDia: true,
  horasNoche: true,
  tiempoEspera: true,
  horaInicioReal: true,
  horaFinReal: true,
  pausaMin: true,
  horasEstado: true,
  horasEnviadasAt: true,
  horasRevisadasAt: true,
  horasNota: true,
  horasDeclaradas: true,
  paradasCalculadasAt: true,
  finFueraDeBase: true,
  gpsFin: true,
  estimacionRuta: true,
  comentarios: true,
  kilometrosReales: true,
  circuito: true,
  circuitoKmBase: true,
  circuitoMinBase: true,
  // Peajes por los que pasa el servicio (GPS o ruta), para estimar su costo cuando no hay comprobantes.
  peajesRuta: true,
  recorridoEstado: true,
  retiroPaqueteAt: true,
  retiroConfirmadoAt: true,
  kilometros: true,
  precioKm: true,
  areaC: true,
  costoEspera: true,
  costoTraforoFrejusBrennero: true,
  peajes: true,
  vignetta: true,
  costoHotel: true,
  costoOtros: true,
  pagoRecibido: true,
  costoCombustible: true,
  clienteConfirmado: true,
  sinPeajeIda: true,
  sinPeajeVuelta: true,
  sinCombustible: true,
  faltantesExcepcion: true,
  faltantesExcepcionNota: true,
  faltantesExcepcionPor: true,
  faltantesExcepcionAt: true,
  compactadoId: true,
  compactadoOrden: true,
  createdAt: true,
  updatedAt: true,
};

export const createRecord = (data) =>
  prisma.record.create({ data, include: RECORD_INCLUDE });

export const findRecordById = (id) =>
  prisma.record.findUnique({ where: { id }, include: RECORD_INCLUDE });

// Usado por el sync de AppSheet para saber si una fila de la planilla ya se importo
// (origenExternoId es unico) antes de volver a crearla.
export const findRecordByOrigenExternoId = (origenExternoId) =>
  prisma.record.findUnique({ where: { origenExternoId }, select: { id: true } });

// Todos los codigos ya usados - el sync de AppSheet lo usa para saber si el CODIGO de
// una fila (columna CÓDIGO de la planilla) ya esta tomado por OTRO registro distinto
// antes de intentar crear con ese mismo valor (el codigo en AppSheet no es realmente
// unico: se reutiliza el mismo texto en envios distintos, a diferencia de la columna
// ID que si es unica por fila).
export const findAllCodigos = async () => {
  const records = await prisma.record.findMany({ select: { codigo: true } });
  return new Set(records.map((r) => r.codigo));
};

// Firma liviana (chofer + fecha + km) de los registros con fecha desde "since" -
// el sync de AppSheet la usa para no duplicar registros que ya se cargaron a mano
// (import de CSV) antes de que existiera el origenExternoId. Solo mira registros SIN
// origenExternoId: los que ya vienen de un sync anterior se distinguen por su propio
// origenExternoId (chequeo aparte, ver findRecordByOrigenExternoId), no por esta firma
// - si se los incluyera aca, un chofer con 2 viajes reales distintos el mismo dia y el
// mismo KM (ej. 2 vueltas de "naveta" a 25km) haria que el segundo se descarte como si
// fuera un duplicado del primero.
export const findRecordDedupSignatures = async (since) => {
  const records = await prisma.record.findMany({
    where: { fechaServicio: { gte: since }, origenExternoId: null },
    select: { driverId: true, fechaServicio: true, kilometros: true },
  });
  return records.map((r) => ({
    driverId: r.driverId,
    dateKey: romeDay(r.fechaServicio),
    kilometros: r.kilometros,
  }));
};

// filters: { driverId?: string, dateRange?: { gte: Date, lt: Date }, spedizzioneFilter?: object }
export const findRecords = ({ driverId, dateRange, spedizzioneFilter } = {}) =>
  prisma.record.findMany({
    where: {
      ...(driverId ? { driverId } : {}),
      ...(dateRange ? { fechaServicio: { gte: dateRange.gte, lt: dateRange.lt } } : {}),
      ...(spedizzioneFilter ?? {}),
    },
    select: RECORD_SELECT_LIST,
    orderBy: { fechaServicio: "desc" },
  });

// Version minima para el dashboard del Admin (ver toResumenResponse en record.service.js): solo lo que
// usan sus calculos. Sin descripcion, jornada, ruta, salida ni los traspasos entre choferes (que
// necesitan consultas extra), es mucho menos para leer y para mandar.
const RECORD_SELECT_RESUMEN = {
  id: true,
  estado: true,
  ...RECORD_RELATIONS_SELECT,
  fechaServicio: true,
  eta: true,
  etaPendiente: true,
  createdAt: true,
  codigo: true,
  destinazione: true,
  spedizzione: true,
  extrasPiazzaZona: true,
  appsheetSyncFallido: true,
  horasDia: true,
  horasNoche: true,
  kilometros: true,
  kilometrosReales: true,
  precioKm: true,
  areaC: true,
  costoEspera: true,
  costoTraforoFrejusBrennero: true,
  peajes: true,
  vignetta: true,
  costoHotel: true,
  costoOtros: true,
  pagoRecibido: true,
  costoCombustible: true,
  // Para estimar los peajes de los sentidos sin mancato (ver attachFaltantes / peajesEstimados.service.js): la ruta guardada, lo declarado y el viaje compactado.
  vehicleId: true,
  peajesRuta: true,
  sinPeajeIda: true,
  sinPeajeVuelta: true,
  compactadoId: true,
  compactadoOrden: true,
};

export const findRecordsResumen = ({ dateRange, spedizzioneFilter } = {}) =>
  prisma.record.findMany({
    where: {
      ...(dateRange ? { fechaServicio: { gte: dateRange.gte, lt: dateRange.lt } } : {}),
      ...(spedizzioneFilter ?? {}),
    },
    select: RECORD_SELECT_RESUMEN,
    orderBy: { fechaServicio: "desc" },
  });

// Export CSV de Registros (ver record.service.js): mismos filtros de dateRange/
// spedizzioneFilter (scoping del actor) que findRecords, mas driverId/clientId/
// vehicleId/seccionWhere/zonaValues/estadoValues puntuales que el usuario elige en el
// modal de export. seccionWhere ya viene armado por el service (igual que
// spedizzioneFilter/AREA_SPEDIZZIONE_WHERE) para poder representar "Extras Piazza"
// como spedizzione IN ('EXTRA_PIAZZA') OR NULL sin depender de que Prisma soporte
// null dentro de un "in". El filtro de hora del dia (fromTime/toTime) NO se resuelve
// aca - se aplica despues en JS sobre este resultado (ver exportRecordsForActor).
// Zona del export. DHL Milano y AB Service se guardan SIN zona (solo Roma y Extras Piazza la llevan), asi que "Milano" tambien
// incluye los DHL/AB Service sin zona: antes el filtro Zona = Milano dejaba afuera todo DHL Milano.
const zonaWhere = (zonaValues) => {
  if (!zonaValues?.length) return null;
  const conditions = [];
  if (zonaValues.includes("ROMA")) conditions.push({ extrasPiazzaZona: "ROMA" });
  if (zonaValues.includes("MILANO")) {
    conditions.push({ extrasPiazzaZona: "MILANO" }, { extrasPiazzaZona: null, spedizzione: { in: ["DHL", "AB_SERVICE"] } });
  }
  return { OR: conditions };
};

const exportWhere = ({ dateRange, spedizzioneFilter, driverId, clientId, vehicleId, seccionWhere, zonaValues, estadoValues } = {}) => ({
  ...(dateRange ? { fechaServicio: { gte: dateRange.gte, lt: dateRange.lt } } : {}),
  ...(driverId ? { driverId } : {}),
  ...(clientId ? { clientId } : {}),
  ...(vehicleId ? { vehicleId } : {}),
  ...(estadoValues?.length ? { estado: { in: estadoValues } } : {}),
  // Los filtros que traen un OR propio van en AND para que no se pisen entre si.
  AND: [spedizzioneFilter, seccionWhere, zonaWhere(zonaValues)].filter(Boolean),
});

export const findRecordsForExport = (filters = {}) =>
  prisma.record.findMany({
    where: exportWhere(filters),
    select: RECORD_SELECT_LIST,
    orderBy: { fechaServicio: "asc" },
  });

// Las exportaciones leen el historico en tandas (primero los ids, despues cada tanda con todas sus relaciones): traer miles de
// servicios con sus relaciones de una sola vez llenaba la memoria del servidor (512 MB en Render).
export const findRecordIdsForExport = async (filters = {}) =>
  (
    await prisma.record.findMany({
      where: exportWhere(filters),
      select: { id: true },
      orderBy: [{ fechaServicio: "asc" }, { eta: "asc" }, { id: "asc" }],
    })
  ).map((r) => r.id);

export const findRecordsForExportByIds = (ids) =>
  prisma.record.findMany({ where: { id: { in: ids } }, select: RECORD_SELECT_LIST });

// Export completo: TODAS las columnas del servicio (menos el poligono de la ruta, que pesa mucho y no sirve en una planilla) y todo lo
// relacionado: paradas, peajes y combustible asignados, archivos, traspaso y reprogramacion.
export const findRecordsForFullExportByIds = (ids) =>
  prisma.record.findMany({
    where: { id: { in: ids } },
    omit: { rutaGeometria: true },
    include: {
      driver: { select: { id: true, nombre: true, apellido: true } },
      vehicle: { select: { id: true, targa: true, modelo: true, categoria: true } },
      vehiculoFinal: { select: { id: true, targa: true, modelo: true } },
      client: { select: { id: true, nombre: true } },
      stops: { orderBy: { orden: "asc" } },
      combustibles: { orderBy: { fechaHora: "asc" }, select: { id: true, monto: true, fechaHora: true, metodo: true, asignacion: true } },
      mancatos: {
        orderBy: { fechaHoraTransito: "asc" },
        select: { id: true, numero: true, fechaHoraTransito: true, tramo: true, asignacion: true, costo: true, pagado: true },
      },
      files: { select: { tipoArchivo: true } },
      continuaciones: { select: { codigo: true, estado: true, traspasoHora: true, driver: { select: { nombre: true, apellido: true } } } },
      servicioOrigen: { select: { codigo: true, driver: { select: { nombre: true, apellido: true } } } },
      reprogramadoDe: { select: { codigo: true } },
    },
  });

// Busqueda liviana por codigo/cliente/chofer/destino, con limite - pensada para tipear
// mientras se busca, no para traer todo el historico y filtrar en el navegador.
const SEARCH_RESULTS_LIMIT = 50;
// Con filtros (chofer, vehiculo, fechas...) la busqueda es mas especifica: se devuelven mas resultados (y el total, para avisar si hay mas).
const FILTERED_SEARCH_LIMIT = 300;

// filters: { driverId, vehicleId, clientId, estados[], targa, spedizzione, montoMin, montoMax, dateRange: { gte?, lt? } } - todos opcionales.
// "driverId" de arriba (el del chofer que consulta) manda sobre el filtro de chofer.
const searchWhere = ({ q, driverId, spedizzioneFilter, filters = {} }) => ({
  ...((driverId ?? filters.driverId) ? { driverId: driverId ?? filters.driverId } : {}),
  ...(filters.vehicleId ? { vehicleId: filters.vehicleId } : {}),
  ...(filters.clientId ? { clientId: filters.clientId } : {}),
  ...(filters.estados?.length ? { estado: { in: filters.estados } } : {}),
  // Monto recibido (pagoRecibido) entre montoMin y montoMax, ambos incluidos; los servicios sin monto no entran.
  ...(filters.montoMin != null || filters.montoMax != null
    ? { pagoRecibido: { ...(filters.montoMin != null ? { gte: filters.montoMin } : {}), ...(filters.montoMax != null ? { lte: filters.montoMax } : {}) } }
    : {}),
  ...(filters.targa ? { vehicle: { targa: { contains: filters.targa, mode: "insensitive" } } } : {}),
  ...(filters.dateRange?.gte || filters.dateRange?.lt
    ? { fechaServicio: { ...(filters.dateRange.gte ? { gte: filters.dateRange.gte } : {}), ...(filters.dateRange.lt ? { lt: filters.dateRange.lt } : {}) } }
    : {}),
  // spedizzioneFilter (EXTRAS_PIAZZA) trae su propia clave OR - en AND aparte para
  // no pisar el OR de los campos de busqueda de abajo.
  AND: [
    spedizzioneFilter ?? {},
    filters.spedizzione ? { spedizzione: filters.spedizzione } : {},
    q
      ? {
          OR: [
            { codigo: { contains: q, mode: "insensitive" } },
            { shipment: { contains: q } },
            { orderNumero: { contains: q } },
            // Un codigo o numero tambien se busca dentro del texto de origen. Solo si parece uno, para que buscar un nombre no traiga de todo.
            ...(q.length >= 5 && /\d/.test(q) ? [{ descripcion: { contains: q, mode: "insensitive" } }] : []),
            { destinazione: { contains: q, mode: "insensitive" } },
            { client: { nombre: { contains: q, mode: "insensitive" } } },
            { driver: { nombre: { contains: q, mode: "insensitive" } } },
            { driver: { apellido: { contains: q, mode: "insensitive" } } },
            { vehicle: { targa: { contains: q, mode: "insensitive" } } },
          ],
        }
      : {},
  ],
});

// Devuelve { records, total }: total = cuantos coinciden en total (puede ser mas que los devueltos).
export const searchRecords = async ({ q, driverId, spedizzioneFilter, filters, filtered = false }) => {
  const where = searchWhere({ q, driverId, spedizzioneFilter, filters });
  const [records, total] = await Promise.all([
    prisma.record.findMany({
      where,
      select: RECORD_SELECT_LIST,
      orderBy: { fechaServicio: "desc" },
      take: filtered ? FILTERED_SEARCH_LIMIT : SEARCH_RESULTS_LIMIT,
    }),
    prisma.record.count({ where }),
  ]);
  return { records, total };
};

// Pendientes (IN_SOSPESO/IN_CONSEGNA/RITIRATO) acotado a una ventana de fechaServicio
// (panel de "Pendientes" de Registros) - no tiene sentido traer TODOS los registros
// historicos (miles ya, con la sincronizacion de AppSheet) solo para filtrar los
// pocos que estan en curso ahora mismo.
const EN_PROCESO_ESTADOS = ["IN_SOSPESO", "IN_CONSEGNA", "RITIRATO"];

export const findRecordsPending = ({ driverId, gte, lt, spedizzioneFilter } = {}) =>
  prisma.record.findMany({
    where: {
      estado: { in: EN_PROCESO_ESTADOS },
      fechaServicio: { gte, lt },
      ...(driverId ? { driverId } : {}),
      ...(spedizzioneFilter ?? {}),
    },
    select: RECORD_SELECT_LIST,
    orderBy: { eta: "asc" },
  });

// Servicios todavia sin chofer o sin vehiculo (los que entran directo desde el portal del cliente llevan las fichas internas "Sin asignar"): de cualquier fecha, los
// mas proximos primero. Solo los que siguen en curso (un servicio anulado, entregado o reprogramado ya no hay que asignarlo).
export const findRecordsSinAsignar = ({ spedizzioneFilter } = {}) =>
  prisma.record.findMany({
    where: {
      estado: { in: EN_PROCESO_ESTADOS },
      // La matricula no cuenta: la pone la app cuando el chofer acepta.
      driver: { correoElectronico: SIN_ASIGNAR_CORREO },
      // Los de una app conectada (App Piazza) ya estan en la lista del dia, donde se les asigna chofer y vehiculo: no se repiten arriba.
      NOT: { solicitud: { is: { collegamentoId: { not: null } } } },
      ...(spedizzioneFilter ?? {}),
    },
    select: RECORD_SELECT_LIST,
    orderBy: { eta: "asc" },
    take: 200,
  });

// Version liviana de findRecords: solo lo necesario para armar un acordeon de dias
// (conteos), sin stops/ruta/economico. El agrupado por dia calendario se hace en el
// frontend (misma logica que ya usa para la vista completa), asi no hay riesgo de
// que el "dia" del backend no coincida con el "dia" que ve el usuario en su huso horario.
export const findRecordsSummary = ({ driverId, dateRange, spedizzioneFilter } = {}) =>
  prisma.record.findMany({
    where: {
      ...(driverId ? { driverId } : {}),
      ...(dateRange ? { fechaServicio: { gte: dateRange.gte, lt: dateRange.lt } } : {}),
      ...(spedizzioneFilter ?? {}),
    },
    select: {
      id: true,
      fechaServicio: true,
      estado: true,
      spedizzione: true,
      extrasPiazzaZona: true,
      kilometros: true,
      kilometrosReales: true,
      // Para marcar los dias con servicios a los que les falta algo (ver utils/faltantes.js).
      rutaDistanciaKm: true,
      vehicleId: true,
      vehicle: { select: { categoria: true } },
      sinPeajeIda: true,
      sinPeajeVuelta: true,
      sinCombustible: true,
      faltantesExcepcion: true,
      compactadoId: true,
      compactadoOrden: true,
    },
    orderBy: { fechaServicio: "desc" },
  });

export const updateRecordById = (id, data, guard = {}) =>
  prisma.record.update({ where: { id, ...guard }, data, include: RECORD_INCLUDE });

// Usado por el mapa de ubicaciones: solo se muestra un chofer si tiene un
// servicio en camino ahora mismo. "ultimaParada" (la parada final) se usa para
// calcular la ruta en vivo desde la posicion actual del chofer.
export const findActiveRecordsByDriverIds = (driverIds) =>
  prisma.record.findMany({
    where: { estado: "IN_CONSEGNA", driverId: { in: driverIds } },
    select: {
      id: true,
      driverId: true,
      codigo: true,
      destinazione: true,
      stops: {
        orderBy: { orden: "desc" },
        take: 1,
        select: { lat: true, lng: true },
      },
    },
  });

export const deleteRecordById = (id) => prisma.record.delete({ where: { id } });

// Si se borra un servicio, los peaje que tenia asignados vuelven a esperar uno nuevo.
export const releaseMancatosOfRecord = (recordId) =>
  prisma.mancatoPagamento.updateMany({
    where: { recordId },
    data: {
      recordId: null,
      asignacion: "EN_ESPERA",
      tramo: null,
      asignacionMotivo: "El servicio asignado se elimino.",
    },
  });

// Si un servicio cambia de vehiculo, los peajes que tenia asignados de otra targa (la del vehiculo que ya no es el suyo) dejan de pertenecerle y
// vuelven a esperar servicio; los de las targas que siguen siendo suyas no se tocan.
export const releaseMancatosOutsideVehicles = (recordId, vehicleIds) =>
  prisma.mancatoPagamento.updateMany({
    where: { recordId, vehicleId: { notIn: vehicleIds } },
    data: {
      recordId: null,
      asignacion: "EN_ESPERA",
      tramo: null,
      asignacionMotivo: "El servicio cambio de vehiculo y la targa de este peaje ya no coincide con la suya.",
    },
  });

// Igual para las cargas de combustible: vuelven a esperar un servicio.
export const releaseCombustiblesOfRecord = (recordId) =>
  prisma.registroCombustible.updateMany({
    where: { recordId },
    data: { recordId: null, asignacion: "EN_ESPERA", asignacionMotivo: "El servicio asignado se elimino." },
  });

// Servicios con horas esperando revision (o devueltas), para la pantalla de aprobacion.
// El detalle pesado (stops, geometria de la ruta) no hace falta aca.
// Lo que tiene km por declarar o aprobar se revisa en la pestaña "Km", no en la de horas.
const SIN_RECLAMO_PENDIENTE = { OR: [{ kmReclamoEstado: null }, { kmReclamoEstado: "APROBADO" }] };
// El filtro por area del actor tambien viene como AND: se suman, no se pisan.
const sinReclamoPendiente = (filtro) => ({ ...(filtro ?? {}), AND: [...(filtro?.AND ?? []), SIN_RECLAMO_PENDIENTE] });

export const findRecordsByHorasEstado = ({ estados, spedizzioneFilter, driverId } = {}) =>
  prisma.record.findMany({
    where: {
      horasEstado: { in: estados },
      ...(driverId ? { driverId } : {}),
      ...sinReclamoPendiente(spedizzioneFilter),
    },
    select: RECORD_SELECT_LIST,
    orderBy: [{ horasEnviadasAt: "asc" }, { fechaServicio: "asc" }],
  });

export const countRecordsByHorasEstado = ({ estado, spedizzioneFilter }) =>
  prisma.record.count({ where: { horasEstado: estado, ...sinReclamoPendiente(spedizzioneFilter) } });
