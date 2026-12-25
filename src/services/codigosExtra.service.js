import { prisma } from "../config/prisma.js";
import { codigoLibre } from "./record.service.js";
import { codigoExtraDeTexto } from "./servicioTexto.service.js";

const INVENTADO = /^EXTRA_PIAZZA-\d{10,}$/;

// Extra Piazza creados con un codigo inventado aunque su texto traia el codigo: se les pone el del texto. Se llama al arrancar; repetirlo no
// cambia nada (los ya corregidos no vuelven a salir y los que no traen codigo se quedan como estan). El log guarda el codigo anterior.
export const rellenarCodigosExtra = async () => {
  const filas = await prisma.record.findMany({
    where: { codigo: { startsWith: "EXTRA_PIAZZA-" } },
    select: { id: true, codigo: true, descripcion: true },
    // El mas antiguo se queda con el codigo tal cual; los repetidos llevan -B, -C.
    orderBy: { createdAt: "asc" },
  });
  let cambiados = 0;
  for (const r of filas) {
    const delTexto = INVENTADO.test(r.codigo) ? codigoExtraDeTexto(r.descripcion) : null;
    if (!delTexto) continue;
    try {
      const codigo = await codigoLibre(delTexto);
      if (!codigo) continue;
      await prisma.record.update({ where: { id: r.id }, data: { codigo } });
      console.log(`[codigos-extra] ${r.codigo} -> ${codigo}`);
      cambiados += 1;
    } catch (err) {
      console.error(`[codigos-extra] no se pudo corregir ${r.codigo}: ${err.message}`);
    }
  }
  console.log(`[codigos-extra] ${cambiados} de ${filas.length} codigos inventados corregidos`);
  return cambiados;
};
