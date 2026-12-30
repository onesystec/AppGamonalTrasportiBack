import { z } from "zod";
import { limpiarNombre, MOTIVOS_SIN_FIRMA } from "../constants/pruebaEntrega.js";

// Los mensajes no repiten lo escrito: el nombre es un dato personal.
export const ricezioneSchema = z.object({
  recibidoPor: z.string().max(120, "El nombre es demasiado largo (120 caracteres como maximo)").transform(limpiarNombre).optional(),
  motivo: z.enum(MOTIVOS_SIN_FIRMA).optional(),
});
