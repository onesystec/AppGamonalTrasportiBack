import { prisma } from "../config/prisma.js";
import { SALIDA_LAINATE } from "../constants/salidaPorDefecto.js";
import { etiquetasDeGiro } from "../utils/paradaGiro.js";
import { rehacerParadas } from "./record.service.js";
import { paradasDelGiro, salidaDelGiro } from "./servicioTexto.service.js";

// "Giro (4 tappe)" es lo que el lector pone como destino de un giro: no es una direccion.
const MARCA_GIRO = /^Giro \(\d+ tappe\)$/;

const puntoDeSalida = (lugar) => {
  if (!lugar) return null;
  return /^lainate\b/i.test(lugar) ? SALIDA_LAINATE : { direccion: lugar };
};

// Paradas y salida de un Extra Piazza cuyo destino es un giro. null si no lo es o su texto no trae la lista.
export const rutaDelGiro = ({ servicio, destinazione, descripcion, ritiro }) => {
  if (servicio !== "EXTRA_PIAZZA" || !MARCA_GIRO.test(destinazione?.trim() ?? "")) return null;
  const paradas = etiquetasDeGiro(paradasDelGiro(descripcion));
  return paradas.length ? { paradas, salida: puntoDeSalida(ritiro ?? salidaDelGiro(descripcion)) } : null;
};

// Giros creados con la marca como unica parada. Solo los que siguen en suspenso: en los que ya salieron o se entregaron cambiaria la ruta (y con
// ella km y pagos). Se llama al arrancar; repetirlo no cambia nada porque el destino corregido ya no es la marca.
export const rellenarParadasGiro = async () => {
  const filas = await prisma.record.findMany({
    where: { estado: "IN_SOSPESO", destinazione: { startsWith: "Giro (" } },
    include: { stops: { orderBy: { orden: "asc" } } },
  });
  let cambiados = 0;
  for (const r of filas) {
    if (!MARCA_GIRO.test(r.destinazione ?? "") || r.stops.length > 1) continue;
    const ruta = rutaDelGiro({ servicio: "EXTRA_PIAZZA", destinazione: r.destinazione, descripcion: r.descripcion });
    if (!ruta) continue;
    try {
      await rehacerParadas(r, ruta);
      console.log(`[giros] ${r.codigo}: ${ruta.paradas.length} paradas en lugar de "${r.destinazione}"`);
      cambiados += 1;
    } catch (err) {
      console.error(`[giros] no se pudo corregir ${r.codigo}: ${err.message}`);
    }
  }
  if (filas.length) console.log(`[giros] ${cambiados} de ${filas.length} giros corregidos`);
  return cambiados;
};
