import { z } from "zod";

// Categoria de consumo (ver config/faltantes.js); un texto vacio la quita.
const categoriaField = z.preprocess(
  (value) => (value === "" ? null : value),
  z.enum(["AUTO_FURGONCINO", "H1_L1", "H2_L2", "CASONATO"], { errorMap: () => ({ message: "Categoria invalida" }) })
    .nullable()
    .optional()
);

// Combustible del vehiculo. Al crear es obligatorio; al editar se puede cambiar (no se puede dejar vacio).
const COMBUSTIBLE_VALUES = ["BENZINA", "DIESEL"];

// SIN_ASIGNAR: vehiculos importados automaticamente desde Velocity Fleet (ver
// syncVehiclesFromVelocityFleetForActor en vehicle.service.js) que todavia no tienen
// area real cargada a mano.
const AREA_VALUES = ["EXTRAS_PIAZZA", "DHL", "FARMACIA", "SIN_ASIGNAR"];
const GRUPO_VALUES = ["SOCIEDAD", "MILANO_NORD", "MILANO_SUD", "ROMA", "FARMACIA"];
const EMPRESA_VEHICULO_VALUES = ["GAMONAL", "PIAZZA"];
const ESTADO_VEHICULO_VALUES = ["DISPONIBLE", "EN_MANTENIMIENTO", "FUERA_DE_SERVICIO"];

const targaSchema = z
  .string()
  .trim()
  .min(1, "La targa es obligatoria")
  .transform((value) => value.toUpperCase());

// Estos campos llegan via multipart/form-data (multer), donde todo es string - a
// diferencia de z.coerce.boolean() (que trata cualquier string no vacio, incluido
// "false", como true), esto interpreta el string tal cual.
const booleanFromFormSchema = z
  .union([z.boolean(), z.enum(["true", "false"])])
  .transform((value) => value === true || value === "true");

// Ficha del vehiculo (marca, VIN, seguro, bollo...). Un texto vacio borra el dato.
const vacioANull = (schema) => z.preprocess((value) => (value === "" ? null : value), schema.nullable().optional());
const textoFicha = (max = 120) => vacioANull(z.string().trim().max(max, `Maximo ${max} caracteres`));
const fechaFicha = vacioANull(z.coerce.date({ errorMap: () => ({ message: "Fecha invalida" }) }));
const fichaFields = {
  marca: textoFicha(),
  tipo: textoFicha(),
  anio: vacioANull(z.coerce.number().int().min(1950, "Año invalido").max(2100, "Año invalido")),
  vin: textoFicha(),
  codigo: textoFicha(),
  notas: textoFicha(4000),
  estadoNota: textoFicha(500),
  fechaCompra: fechaFicha,
  titular: textoFicha(),
  companiaSeguro: textoFicha(),
  estadoCobertura: textoFicha(),
  bolloVence: fechaFicha,
  otroDocVence: fechaFicha,
};

export const createVehicleSchema = z.object({
  targa: targaSchema,
  modelo: z.string().trim().min(1, "El modelo es obligatorio"),
  area: z.enum(AREA_VALUES, { errorMap: () => ({ message: "Area invalida" }) }),
  grupo: z.enum(GRUPO_VALUES, { errorMap: () => ({ message: "Grupo invalido" }) }).optional(),
  estado: z.enum(ESTADO_VEHICULO_VALUES).optional(),
  categoria: categoriaField,
  combustible: z.enum(COMBUSTIBLE_VALUES, { errorMap: () => ({ message: "Elige si usa benzina o diesel" }) }),
  poliza: z.coerce.date().optional(),
  rTecnica: z.coerce.date().optional(),
  kmUltimoMantenimiento: z.coerce.number().nonnegative().optional(),
  kmActual: z.coerce.number().nonnegative().optional(),
  autorizadoAreaC: booleanFromFormSchema.optional(),
  mostrarEnMapa: booleanFromFormSchema.optional(),
  empresa: z.enum(EMPRESA_VEHICULO_VALUES, { errorMap: () => ({ message: "Empresa invalida" }) }).optional(),
});

export const updateVehicleSchema = z.object({
  targa: targaSchema.optional(),
  modelo: z.string().trim().min(1).optional(),
  area: z.enum(AREA_VALUES).optional(),
  grupo: z.enum(GRUPO_VALUES).optional(),
  estado: z.enum(ESTADO_VEHICULO_VALUES).optional(),
  categoria: categoriaField,
  combustible: z.enum(COMBUSTIBLE_VALUES, { errorMap: () => ({ message: "Combustible invalido" }) }).optional(),
  poliza: z.coerce.date().optional(),
  rTecnica: z.coerce.date().optional(),
  kmUltimoMantenimiento: z.coerce.number().nonnegative().optional(),
  kmActual: z.coerce.number().nonnegative().optional(),
  autorizadoAreaC: booleanFromFormSchema.optional(),
  mostrarEnMapa: booleanFromFormSchema.optional(),
  empresa: z.enum(EMPRESA_VEHICULO_VALUES).optional(),
  ...fichaFields,
});

// Mostrar u ocultar en el Mapa uno o varios vehiculos (la fila de cada vehiculo y los botones "Mostrar todos" / "Ocultar todos").
export const mapaVisibilidadSchema = z.object({
  ids: z.array(z.string().uuid("Id invalido")).min(1, "Elige al menos un vehiculo").max(1000),
  mostrarEnMapa: z.boolean(),
});

export const idParamSchema = z.object({
  id: z.string().uuid("Id invalido"),
});

// Detalle de excesos de velocidad a demanda (Control de Flota): un dia de Roma o un
// vehiculo; sin ninguno de los dos se devuelven los ultimos (campanita).
export const speedingEventsQuerySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha invalida").optional(),
  vehicleId: z.string().uuid("Id invalido").optional(),
});

export const mantenimientoIdParamSchema = z.object({
  id: z.string().uuid("Id invalido"),
  mantenimientoId: z.string().uuid("Id invalido"),
});

// ETA a un destino escrito a mano (Mapa) - origenLat/Lng vienen del propio front (la
// posicion que ya esta mostrando en el marcador, sea del GPS del vehiculo o del
// celular del chofer), no se vuelve a resolver del lado del backend.
export const etaToDestinationSchema = z.object({
  origenLat: z.coerce.number().min(-90).max(90),
  origenLng: z.coerce.number().min(-180).max(180),
  destino: z.string().trim().min(1, "El destino es obligatorio"),
});

// Punto de encuentro (Mapa): cada extremo es la posicion de un vehiculo (lat/lng, la que el front ya tiene) o una direccion escrita.
const puntoSchema = z.union([
  z.object({
    lat: z.coerce.number().min(-90).max(90),
    lng: z.coerce.number().min(-180).max(180),
    label: z.string().trim().max(200).optional(),
  }),
  z.object({ direccion: z.string().trim().min(2, "La dirección es obligatoria").max(300) }),
]);

export const meetingPointSchema = z.object({ a: puntoSchema, b: puntoSchema });

const coordsSchema = z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) });

export const meetingSuggestionsSchema = z.object({ a: coordsSchema, b: coordsSchema });

export const meetingRoutesSchema = z.object({
  a: z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }),
  b: z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }),
  punto: z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }),
});

// Seccion "Area C" del Mapa - pagado siempre obligatorio (no ".optional()"): el
// checkbox del formulario del front siempre manda un valor concreto en cada submit, y
// del lado del service data.pagado decide tambien si se pisa paidAt - un
// "undefined" ahi lo pondria en null por error.
export const updateAreaCEntrySchema = z.object({
  pagado: booleanFromFormSchema,
});

export const registerKmSchema = z
  .object({
    kmUltimoMantenimiento: z.coerce.number().nonnegative().optional(),
    // Dia del ultimo tagliando (AAAA-MM-DD): desde el dia siguiente el GPS cuenta los km.
    fechaUltimoMantenimiento: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha invalida").optional()
    ),
    kmActual: z.coerce.number().nonnegative().optional(),
  })
  .refine((data) => data.kmUltimoMantenimiento !== undefined || data.kmActual !== undefined || data.fechaUltimoMantenimiento !== undefined, {
    message: "Cargar al menos un valor de KM",
  });
