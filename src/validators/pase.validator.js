import { z } from "zod";
import { romeDateTime } from "./horas.validator.js";

const id = z.string().uuid();
const lugar = z.string().trim().min(3, "Escribe el lugar").max(250);
const codigo = z.string().trim().regex(/^\d{6}$/, "El código tiene 6 números");
const referencia = { id: id.optional(), codigo: codigo.optional() };
const conReferencia = (d) => Boolean(d.id) !== Boolean(d.codigo);

export const paseIdSchema = z.object({ id });
export const gpsSchema = z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) });
export const crearPaseSchema = z.object({ recordId: id, paraId: id.optional().nullable(), lugar });
export const consultarPaseSchema = z.object(referencia).refine(conReferencia, "Indica el código");
export const recibirPaseSchema = z
  .object({
    ...referencia,
    desde: z.enum(["SALIDA", "ENTREGA", "OTRO"]),
    desdeRecordId: id.optional(),
    desdeTexto: lugar.optional(),
    lugar: lugar.optional(),
    hora: romeDateTime("La hora").optional(),
  })
  .refine(conReferencia, "Indica el código")
  .refine((d) => d.desde !== "ENTREGA" || d.desdeRecordId, "Elige de qué entrega vienes")
  .refine((d) => d.desde !== "OTRO" || d.desdeTexto, "Escribe dónde estás");
