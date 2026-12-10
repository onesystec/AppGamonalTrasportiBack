import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { FALTANTES_ESTADOS } from "../config/faltantes.js";

export const savePeajesRuta = (recordId, peajesRuta) =>
  prisma.record.update({ where: { id: recordId }, data: { peajesRuta: peajesRuta ?? Prisma.DbNull }, select: { id: true } });

export const findPeajesRutaOf = (recordId) => prisma.record.findUnique({ where: { id: recordId }, select: { id: true, peajesRuta: true } });

// Servicios con peajes detectados y mancatos asignados a un tramo: de ahi sale el tarifario (ver utils/peajeTarifa.js).
export const findObservacionesTarifa = () =>
  prisma.record.findMany({
    where: { peajesRuta: { not: Prisma.DbNull }, mancatos: { some: { tramo: { not: null } } } },
    select: { peajesRuta: true, mancatos: { where: { tramo: { not: null } }, select: { costo: true, tramo: true } } },
  });

// Servicios terminados desde una fecha, para calcular sus peajes: con la marca de si ya tienen la ruta y el recorrido del GPS.
export const findServiciosParaPeajes = ({ desde }) =>
  prisma.record
    .findMany({
      where: { estado: { in: FALTANTES_ESTADOS }, fechaServicio: { gte: desde } },
      orderBy: { fechaServicio: "desc" },
      select: { id: true, codigo: true, compactadoId: true, recorridoEstado: true, peajesRuta: true },
    })
    .then((rows) => rows.map(({ peajesRuta, ...row }) => ({ ...row, tieneRuta: peajesRuta != null, fuenteRuta: peajesRuta?.fuente ?? null })));
