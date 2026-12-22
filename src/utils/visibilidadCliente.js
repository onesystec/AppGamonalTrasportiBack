import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_TARGA } from "../constants/sinAsignar.js";

// Que vehiculos puede ver alguien de fuera de la oficina. Cada usuario cliente (User.clienteVehiculos) y cada app conectada
// (Collegamento.vehiculosCondivisos) tiene su lista, que se marca en "Acceso clientes". Ante la duda no se muestra: ni targa ni posicion.
// El servicio en si se sigue viendo.
const normaliza = (targa) => String(targa ?? "").replace(/\s+/g, "").toUpperCase();

// Las targas de una lista de ids. Sin cache: al desmarcar un vehiculo deja de verse en la siguiente consulta.
export const targasVisiblesDe = async (ids) => {
  if (!ids?.length) return new Set();
  const vehiculos = await prisma.vehiculo.findMany({ where: { id: { in: ids } }, select: { targa: true } });
  return new Set(vehiculos.map((v) => normaliza(v.targa)));
};

export const esTargaVisible = (targa, visibles) => Boolean(targa) && Boolean(visibles?.has(normaliza(targa)));

// Para un vehiculo leido junto al servicio (select { targa }).
export const targaParaCliente = (vehicle, visibles) => (vehicle?.targa !== SIN_ASIGNAR_TARGA && esTargaVisible(vehicle?.targa, visibles) ? vehicle.targa : null);

// Un servicio del seguimiento (vehiculo = targa): si no es visible sale sin targa y sin posicion.
export const sinVehiculoOculto = (s, visibles) => (esTargaVisible(s.vehiculo, visibles) ? s : { ...s, vehiculo: null, gps: null, sinGps: false });
