import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_TARGA } from "../constants/sinAsignar.js";

// Que vehiculos puede ver alguien de fuera de la oficina (usuarios de empresas cliente y apps conectadas): solo los que el Admin o Responsable marco
// en Vehiculos (Vehiculo.visibleCliente). Ante la duda no se muestra: ni targa ni posicion. El servicio en si se sigue viendo.
const normaliza = (targa) => String(targa ?? "").replace(/\s+/g, "").toUpperCase();

// Sin cache: al desmarcar un vehiculo deja de verse en la siguiente consulta.
export const targasVisiblesCliente = async () => {
  const vehiculos = await prisma.vehiculo.findMany({ where: { visibleCliente: true }, select: { targa: true } });
  return new Set(vehiculos.map((v) => normaliza(v.targa)));
};

export const esTargaVisible = (targa, visibles) => Boolean(targa) && visibles.has(normaliza(targa));

// Para un vehiculo leido junto al servicio (select { targa, visibleCliente }).
export const targaParaCliente = (vehicle) => (vehicle?.visibleCliente === true && vehicle.targa && vehicle.targa !== SIN_ASIGNAR_TARGA ? vehicle.targa : null);

// Un servicio del seguimiento (vehiculo = targa): si no es visible sale sin targa y sin posicion.
export const sinVehiculoOculto = (s, visibles) => (esTargaVisible(s.vehiculo, visibles) ? s : { ...s, vehiculo: null, gps: null, sinGps: false });
