import { z } from "zod";
import { romeDay } from "../utils/romeTime.js";

export const AREA_VALUES = [
  "DHL_MILANO",
  "DHL_ROMA",
  "EXTRAS_PIAZZA_MILANO",
  "EXTRAS_PIAZZA_ROMA",
  "AB_SERVICE",
  "FARMACIA",
];

// Los formularios llegan como multipart: todo viene como string, y un campo opcional sin
// completar puede venir vacio.
const emptyToUndefined = (value) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const romeToday = () => romeDay();

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha invalida")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "Fecha invalida");

const fechaNoFutura = dateOnly.refine((value) => value <= romeToday(), "La fecha no puede ser futura");

// Acepta "45,50" y "45.50"; siempre 2 decimales (es plata).
const monto = z
  .preprocess(
    (value) => (typeof value === "string" ? value.trim().replace(",", ".") : value),
    z.coerce
      .number({ invalid_type_error: "Monto invalido" })
      .positive("El monto debe ser mayor a 0")
      .max(99999999.99, "Monto demasiado alto")
  )
  .transform((value) => Math.round(value * 100) / 100);

const targa = z
  .string()
  .trim()
  .min(1, "La targa es obligatoria")
  .max(20)
  .transform((value) => value.replace(/\s+/g, "").toUpperCase());

const metodo = z.string().trim().min(1, "Indica la gasolinera").max(80);

// Hora de la carga, en hora de Roma.
const hora = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora invalida (usa HH:MM)");

const ASIGNACION_VALUES = ["AUTO", "SUGERIDO", "CONFIRMADO", "MANUAL", "EN_ESPERA", "REVISAR"];

const area = z.enum(AREA_VALUES, { errorMap: () => ({ message: "Elige un area valida" }) });

// Datos opcionales que trae el ticket. "36,10" tambien vale.
const texto = (max) => z.preprocess(emptyToUndefined, z.string().trim().max(max).optional());
const decimal = z.preprocess(
  (v) => (typeof v === "string" ? v.replace(",", ".").trim() || undefined : v),
  z.coerce.number().positive().max(10000).optional()
);

export const createCombustibleSchema = z.object({
  numero: texto(60),
  litros: decimal,
  precioLitro: decimal,
  direccion: texto(200),
  targa,
  // Solo lo usan OWNER/ADMIN; un CHOFER siempre queda como el chofer de su propio registro.
  driverId: z.preprocess(emptyToUndefined, z.string().uuid("Chofer invalido").optional()),
  monto,
  metodo,
  // El chofer no la elige (la deduce el servidor); la oficina si.
  area: z.preprocess(emptyToUndefined, area.optional()),
  fecha: fechaNoFutura,
  hora,
  // Solo OWNER/ADMIN: registrar igual aunque parezca un duplicado.
  forzar: z.enum(["true"]).optional(),
  // Subido desde dentro de un servicio: queda asignado a ese servicio, sin esperar a que el sistema lo adivine por la hora.
  recordId: z.preprocess(emptyToUndefined, z.string().uuid("Servicio invalido").optional()),
});

export const updateCombustibleSchema = z.object({
  hora: hora.optional(),
  // Solo OWNER/ADMIN: servicio elegido a mano ("" = no corresponde a ningun servicio) o confirmar
  // el que propuso el sistema.
  recordId: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z.string().uuid("Servicio invalido").nullable().optional()
  ),
  confirmar: z.enum(["true"]).optional(),
  targa: targa.optional(),
  driverId: z.preprocess(emptyToUndefined, z.string().uuid("Chofer invalido").optional()),
  monto: monto.optional(),
  metodo: metodo.optional(),
  area: area.optional(),
  fecha: fechaNoFutura.optional(),
});

export const idParamSchema = z.object({
  id: z.string().uuid("Id invalido"),
});

const rangeFilters = {
  from: z.preprocess(emptyToUndefined, dateOnly.optional()),
  to: z.preprocess(emptyToUndefined, dateOnly.optional()),
};

// Filtros que mueven tambien las estadisticas. El rango de fechas no: el resumen mensual
// y la serie siempre se miran por mes calendario.
const baseFilters = {
  driverId: z.preprocess(emptyToUndefined, z.string().uuid().optional()),
  targa: z.preprocess(emptyToUndefined, z.string().trim().max(20).optional()),
  area: z.preprocess(emptyToUndefined, z.enum(AREA_VALUES).optional()),
  metodo: z.preprocess(emptyToUndefined, z.string().trim().max(80).optional()),
  // REVISAR = por confirmar + esperando servicio.
  asignacion: z.preprocess(emptyToUndefined, z.enum(ASIGNACION_VALUES).optional()),
  q: z.preprocess(emptyToUndefined, z.string().trim().max(100).optional()),
};

const ORDEN_VALUES = ["recientes", "antiguos", "monto"];

export const listCombustibleQuerySchema = z.object({
  ...baseFilters,
  ...rangeFilters,
  orden: z.preprocess(emptyToUndefined, z.enum(ORDEN_VALUES).optional()),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export const summaryCombustibleQuerySchema = z.object({ ...baseFilters, ...rangeFilters });

export const statsCombustibleQuerySchema = z.object(baseFilters);
