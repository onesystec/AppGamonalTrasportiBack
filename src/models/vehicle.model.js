import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_TARGA } from "../constants/sinAsignar.js";

// La ficha interna "Sin asignar" no es un vehiculo real: no sale en las listas ni para elegir. Tampoco los archivados (ya no estan
// en la flota de GMNL): siguen en la base para que sus servicios, km y costos cuenten en las estadisticas.
const SOLO_REALES = { NOT: { targa: SIN_ASIGNAR_TARGA }, archivado: false };

export const createVehicle = (data) => prisma.vehiculo.create({ data });

export const findVehicleById = (id) => prisma.vehiculo.findUnique({ where: { id } });

export const findVehicles = () => prisma.vehiculo.findMany({ where: SOLO_REALES, orderBy: { createdAt: "desc" } });

// Igual que findVehicles pero con los choferes asignados (solo id y nombre) - para la
// columna "Conductor" de la lista de Vehiculos del front, en la misma consulta.
export const findVehiclesWithDrivers = () =>
  prisma.vehiculo.findMany({
    where: SOLO_REALES,
    orderBy: { createdAt: "desc" },
    include: { choferesAsignados: { select: { id: true, nombre: true, apellido: true } } },
  });

// Version liviana de arriba (sin imagenes/mantenimiento/etc.) - para el cruce con el
// GPS de Velocity Fleet, que solo necesita mapear targa -> vehicleId, y para saber
// cuales NO tienen autorizadoAreaC al detectar entradas al Area C (ver
// listVehicleLivePositionsForActor/checkAreaCEntries en vehicle.service.js). Menos
// columnas viajando en cada consulta a Neon.
export const findVehicleIdsAndTargas = () =>
  prisma.vehiculo.findMany({ select: { id: true, targa: true, autorizadoAreaC: true, mostrarEnMapa: true } });

// El chofer solo puede ver la ficha de su vehiculo habitual o de uno que use en alguno de sus servicios.
export const driverCanSeeVehicle = async (driverId, vehicleId) => {
  const [assigned, used] = await Promise.all([
    prisma.user.count({ where: { id: driverId, vehiculoAsignadoId: vehicleId } }),
    prisma.record.count({ where: { driverId, vehicleId } }),
  ]);
  return assigned > 0 || used > 0;
};

export const updateVehicleById = (id, data) => prisma.vehiculo.update({ where: { id }, data });

// Mostrar u ocultar en el Mapa varios vehiculos de una vez (ver setMapaVisibilityForActor).
export const setVehiclesMostrarEnMapa = (ids, mostrarEnMapa) =>
  prisma.vehiculo.updateMany({ where: { id: { in: ids } }, data: { mostrarEnMapa } });

// Que vehiculos ven los clientes (ver utils/visibilidadCliente.js).
export const setVehiclesVisibleCliente = (ids, visibleCliente) =>
  prisma.vehiculo.updateMany({ where: { id: { in: ids } }, data: { visibleCliente } });

export const deleteVehicleById = (id) => prisma.vehiculo.delete({ where: { id } });
