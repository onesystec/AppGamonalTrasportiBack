import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_TARGA } from "../constants/sinAsignar.js";

// Matricula de cada servicio. La oficina solo elige el chofer: la targa la pone la app cuando el chofer acepta (la que declaro al entrar) y, al
// terminar, se anota con cual lo entrego (puede haber cambiado de vehiculo entre medias).
export const EVENTOS_VEHICULO = { RETIRO: "RETIRO", ENTREGA: "ENTREGA", CORRECCION: "CORRECCION" };

const nombreDe = (persona) => `${persona?.nombre ?? ""} ${persona?.apellido ?? ""}`.trim();

// Vehiculo que el chofer declaro la ultima vez (null si dijo que no tiene, o si ese vehiculo ya no esta disponible).
export const vehiculoActualDe = async (driverId) => {
  const declaracion = await prisma.declaracionVehiculo.findFirst({ where: { driverId }, orderBy: [{ fecha: "desc" }, { id: "desc" }] });
  if (!declaracion?.targa || declaracion.targa === SIN_ASIGNAR_TARGA) return null;
  return prisma.vehiculo.findFirst({
    where: { targa: declaracion.targa, estado: "DISPONIBLE", archivado: false },
    select: { id: true, targa: true, modelo: true },
  });
};

export const anotarVehiculo = async ({ recordId, evento, vehiculo, driver, autor }) => {
  if (!vehiculo?.targa || vehiculo.targa === SIN_ASIGNAR_TARGA) return;
  // El historial nunca puede tumbar la aceptacion ni el cierre del servicio.
  await prisma.recordVehiculoHistorial
    .create({
      data: { recordId, evento, targa: vehiculo.targa, modelo: vehiculo.modelo ?? null, driverNombre: nombreDe(driver) || "—", autorNombre: nombreDe(autor) || null },
    })
    .catch((err) => console.error("[historial vehiculo]", err.message));
};

// El chofer termina sus servicios: queda anotado con que vehiculo, y si es otro que el del retiro se guarda como "furgon con el que termino"
// (es el que miran los peajes y el carburante). Devuelve los vehiculos nuevos para volver a cruzar sus peajes.
export const registrarEntrega = async (actor, recordIds) => {
  const records = await prisma.record.findMany({
    where: { id: { in: recordIds }, driverId: actor.id },
    select: { id: true, vehicleId: true, vehicle: { select: { id: true, targa: true, modelo: true } } },
  });
  if (records.length === 0) return [];
  const actual = await vehiculoActualDe(actor.id);
  const nuevos = new Set();
  for (const record of records) {
    const sinTarga = record.vehicle.targa === SIN_ASIGNAR_TARGA;
    const usado = actual ?? (sinTarga ? null : record.vehicle);
    if (!usado) continue;
    if (usado.id !== record.vehicleId) {
      await prisma.record.update({ where: { id: record.id }, data: sinTarga ? { vehicleId: usado.id } : { vehiculoFinalId: usado.id } });
      nuevos.add(usado.id);
    }
    await anotarVehiculo({ recordId: record.id, evento: EVENTOS_VEHICULO.ENTREGA, vehiculo: usado, driver: actor });
  }
  return [...nuevos];
};
