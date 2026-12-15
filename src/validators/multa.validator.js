import { z } from "zod";
import { AREA_KEYS } from "../constants/areas.js";
import { romeDay } from "../utils/romeTime.js";

const ESTADO_VALUES = ["PENDIENTE", "PAGADO", "VENCIDO"];
const QUIEN_PAGA_VALUES = ["CHOFER_PAGO", "A_DESCONTAR"];
const ORDEN_VALUES = ["urgencia", "recientes", "antiguos", "monto", "datiLimite"];
const TITULAR_VALUES = ["SRL", "INDIVIDUAL"];
// Comunicacion de los datos del conductor (art. 126-bis): PENDIENTE, ENVIADO o NO_REQUERIDO.
const DATI_ESTADO_VALUES = ["PENDIENTE", "ENVIADO", "NO_REQUERIDO"];
const datiEstado = z.enum(DATI_ESTADO_VALUES, { errorMap: () => ({ message: "Estado de datos del conductor invalido" }) });
// Titular del verbale: S.R.L. o ditta individuale.
const titular = z.enum(TITULAR_VALUES, { errorMap: () => ({ message: "Titular invalido (SRL o INDIVIDUAL)" }) });
// Responsable de la oficina que gestiona la multa (nombre corto, ej. "Yan" o "Claudia").
const gestor = z.string().trim().min(1).max(40, "Responsable demasiado largo");

// Los formularios llegan como multipart: todo viene como string, y un campo opcional sin
// completar puede venir vacio.
const emptyToUndefined = (value) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const emptyToNull = (value) => (typeof value === "string" && value.trim() === "" ? null : value);
const boolString = z.enum(["true", "false"]).transform((value) => value === "true");

const romeToday = () => romeDay();

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha invalida")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "Fecha invalida");

// Acepta "12,50" y "12.50"; siempre 2 decimales (es plata).
const costo = z
  .preprocess(
    (value) => (typeof value === "string" ? value.trim().replace(",", ".") : value),
    z.coerce
      .number({ invalid_type_error: "Costo invalido" })
      .positive("El costo debe ser mayor a 0")
      .max(99999999.99, "Costo demasiado alto")
  )
  .transform((value) => Math.round(value * 100) / 100);

const targa = z
  .string()
  .trim()
  .min(1, "La targa es obligatoria")
  .max(20)
  .transform((value) => value.replace(/\s+/g, "").toUpperCase());

const numeroVerbale = z
  .string()
  .trim()
  .min(1, "El numero de verbale es obligatorio")
  .max(60)
  .transform((value) => value.toUpperCase());

const quienPaga = z.enum(QUIEN_PAGA_VALUES, { errorMap: () => ({ message: "Indica si pago el chofer o se descuenta" }) });

// Hora (HH:MM, Roma) de la infraccion; "" la borra.
const hora = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora invalida (HH:MM)");

export const createMultaSchema = z.object({
  numeroVerbale,
  targa,
  // Opcional: una multa nueva puede quedar sin chofer; la app sugiere el posible infractor y la oficina lo confirma.
  driverId: z.preprocess(emptyToUndefined, z.string().uuid("Chofer invalido").optional()),
  // Dia de la infraccion (opcional): sirve para saber quien llevaba el vehiculo ese dia.
  fechaInfraccion: z.preprocess(
    emptyToUndefined,
    dateOnly.refine((value) => value <= romeToday(), "La fecha de la infraccion no puede ser futura").optional()
  ),
  horaInfraccion: z.preprocess(emptyToUndefined, hora.optional()),
  fechaRecepcion: dateOnly.refine((value) => value <= romeToday(), "La fecha de recepcion no puede ser futura"),
  // El verbale trae su propio vencimiento; si no se manda, se usa recepcion + 60 dias.
  fechaVencimiento: z.preprocess(emptyToUndefined, dateOnly.optional()),
  costo,
  quienPaga,
  // Area de servicio a la que se imputa (ver User.areasPermitidas). Un Responsable debe indicarla.
  area: z.preprocess(emptyToUndefined, z.enum(AREA_KEYS).optional()),
  titular: z.preprocess(emptyToUndefined, titular.optional()),
  gestor: z.preprocess(emptyToUndefined, gestor.optional()),
  comentarios: z.preprocess(emptyToUndefined, z.string().trim().max(1000).optional()),
  // Datos del conductor (art. 126-bis): si quita puntos, plazo legal y si ya se enviaron.
  puntosPatente: boolString.optional(),
  datiEstado: z.preprocess(emptyToUndefined, datiEstado.optional()),
  datiLimite: z.preprocess(emptyToUndefined, dateOnly.optional()),
  datiEnviadoAt: z.preprocess(
    emptyToUndefined,
    dateOnly.refine((value) => value <= romeToday(), "La fecha de envio no puede ser futura").optional()
  ),
  datiConductor: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
  // Si es la sancion por no comunicar los datos del conductor: la multa original.
  multaOrigenId: z.preprocess(emptyToUndefined, z.string().uuid("Multa original invalida").optional()),
});

// "" borra los textos opcionales (null); ausente no toca el campo.
export const updateMultaSchema = z.object({
  numeroVerbale: numeroVerbale.optional(),
  targa: targa.optional(),
  // "NINGUNO" quita el chofer (la multa vuelve a "sin chofer" y se muestra el posible infractor); "" no lo toca.
  driverId: z.preprocess(
    (value) => (value === "NINGUNO" ? null : emptyToUndefined(value)),
    z.string().uuid("Chofer invalido").nullable().optional()
  ),
  // "" borra la fecha de infraccion (null).
  fechaInfraccion: z.preprocess(
    emptyToNull,
    dateOnly.refine((value) => value <= romeToday(), "La fecha de la infraccion no puede ser futura").nullable().optional()
  ),
  horaInfraccion: z.preprocess(emptyToNull, hora.nullable().optional()),
  fechaRecepcion: dateOnly.refine((value) => value <= romeToday(), "La fecha de recepcion no puede ser futura").optional(),
  fechaVencimiento: z.preprocess(emptyToUndefined, dateOnly.optional()),
  costo: costo.optional(),
  quienPaga: quienPaga.optional(),
  area: z.preprocess(emptyToNull, z.enum(AREA_KEYS).nullable().optional()),
  titular: z.preprocess(emptyToNull, titular.nullable().optional()),
  gestor: z.preprocess(emptyToNull, gestor.nullable().optional()),
  comentarios: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable().optional()),
  pagado: boolString.optional(),
  descontado: boolString.optional(),
  // Datos del conductor (art. 126-bis); "" borra el estado, las fechas y el conductor declarado.
  puntosPatente: boolString.optional(),
  datiEstado: z.preprocess(emptyToNull, datiEstado.nullable().optional()),
  datiLimite: z.preprocess(emptyToNull, dateOnly.nullable().optional()),
  datiEnviadoAt: z.preprocess(
    emptyToNull,
    dateOnly.refine((value) => value <= romeToday(), "La fecha de envio no puede ser futura").nullable().optional()
  ),
  datiConductor: z.preprocess(emptyToNull, z.string().trim().max(120).nullable().optional()),
  // "" quita el vinculo con la multa original.
  multaOrigenId: z.preprocess(emptyToNull, z.string().uuid("Multa original invalida").nullable().optional()),
});

export const sendMultaSchema = z.object({ enviar: z.boolean().optional() });

export const idParamSchema = z.object({
  id: z.string().uuid("Id invalido"),
});

const listFilters = {
  driverId: z.preprocess(emptyToUndefined, z.string().uuid().optional()),
  targa: z.preprocess(emptyToUndefined, z.string().trim().max(20).optional()),
  q: z.preprocess(emptyToUndefined, z.string().trim().max(100).optional()),
  from: z.preprocess(emptyToUndefined, dateOnly.optional()),
  to: z.preprocess(emptyToUndefined, dateOnly.optional()),
  quienPaga: z.preprocess(emptyToUndefined, z.enum(QUIEN_PAGA_VALUES).optional()),
  // "true": solo las que hay que descontar y todavia no se descontaron.
  descuentoPendiente: z.preprocess(emptyToUndefined, z.enum(["true", "false"]).optional()),
  // SRL / INDIVIDUAL, o SIN = las que no tienen titular indicado.
  titular: z.preprocess(emptyToUndefined, z.enum([...TITULAR_VALUES, "SIN"]).optional()),
  // Responsable que la gestiona (nombre), o SIN = las que no tienen responsable.
  gestor: z.preprocess(emptyToUndefined, z.string().trim().max(40).optional()),
  // Datos del conductor: PENDIENTE (incluye las vencidas), ENVIADO o NO_REQUERIDO; ademas, de las pendientes,
  // VENCIDO (paso el limite legal) o SEMANA (el limite es en los proximos 7 dias).
  datiEstado: z.preprocess(emptyToUndefined, z.enum([...DATI_ESTADO_VALUES, "VENCIDO", "SEMANA"]).optional()),
};

export const listMultasQuerySchema = z.object({
  ...listFilters,
  estado: z.preprocess(emptyToUndefined, z.enum(ESTADO_VALUES).optional()),
  orden: z.preprocess(emptyToUndefined, z.enum(ORDEN_VALUES).optional()),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export const summaryMultasQuerySchema = z.object(listFilters);

// Informe de multas en Excel o PDF con los mismos filtros (y orden) de la lista, sin paginar.
export const exportMultasQuerySchema = z.object({
  ...listFilters,
  estado: z.preprocess(emptyToUndefined, z.enum(ESTADO_VALUES).optional()),
  orden: z.preprocess(emptyToUndefined, z.enum(ORDEN_VALUES).optional()),
  formato: z.enum(["xlsx", "pdf"], { errorMap: () => ({ message: "Formato invalido (xlsx o pdf)" }) }),
});
export const statsMultasQuerySchema = z.object(listFilters);

// Sugerencia de chofer: quien llevaba esa unidad el dia de la infraccion.
export const suggestDriverQuerySchema = z.object({
  targa,
  fecha: dateOnly,
});

// Sugerencias de chofer para varias multas a la vez (las filas visibles de un acordeon): ?ids=a,b,c
export const suggestManyQuerySchema = z.object({
  ids: z
    .string()
    .transform((value) => value.split(",").map((id) => id.trim()).filter(Boolean))
    .pipe(z.array(z.string().uuid("Id invalido")).min(1).max(20)),
});
