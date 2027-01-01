import { test } from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL ??= "postgresql://x:y@localhost:5432/none";
Object.assign(process.env, {
  JWT_SECRET: "0123456789abcdef0123456789abcdef",
  RESET_PASSWORD_URL: "http://localhost:5173/reset",
  RESEND_API_KEY: "x",
  RESEND_FROM_EMAIL: "x@x.io",
  R2_ACCOUNT_ID: "x",
  R2_ACCESS_KEY_ID: "x",
  R2_SECRET_ACCESS_KEY: "x",
  R2_BUCKET_NAME: "x",
  GOOGLE_MAPS_API_KEY: "x",
});
// Sin red: GPS, mapa y avisos fallan en silencio.
globalThis.fetch = async () => {
  throw new Error("sin red en las pruebas");
};

const { prisma } = await import("../src/config/prisma.js");

// Base simulada en memoria: un solo servicio; el resto de las tablas, vacio.
let fila;
const esNulo = (v) => v && typeof v === "object" && ["DbNull", "JsonNull"].includes(v.constructor?.name);
const vacio = { findUnique: async () => null, findFirst: async () => null, findMany: async () => [], count: async () => 0, update: async () => ({}), updateMany: async () => ({ count: 0 }), upsert: async () => ({}), create: async () => ({}), deleteMany: async () => ({ count: 0 }), groupBy: async () => [] };
const modelo = (nombre, extra = {}) => Object.defineProperty(prisma, nombre, { value: { ...vacio, ...extra }, configurable: true });
for (const nombre of Object.keys(prisma).filter((k) => /^[a-z]/.test(k))) modelo(nombre);
modelo("record", {
  findUnique: async () => (fila ? structuredClone(fila) : null),
  update: async ({ data }) => {
    for (const [k, v] of Object.entries(data)) fila[k] = esNulo(v) ? null : v;
    return structuredClone(fila);
  },
});
modelo("user", {
  findUnique: async () => ({ correoElectronico: "chofer@x.io" }),
  findMany: async () => [{ id: "jefe" }],
});

const { anularRecordForActor } = await import("../src/services/anulacion.service.js");
const { anotarKmReprogramadoForActor } = await import("../src/services/reprogramacion.service.js");
const { aprobarReclamoForActor, declararKmForActor, rechazarReclamoForActor } = await import("../src/services/kmReclamo.service.js");
const { computeServicePay } = await import("../src/services/finanzas.service.js");
const { wasWorked } = await import("../src/utils/workedRecords.js");

const admin = { id: "jefe", cargo: "OWNER", areasPermitidas: [] };
const chofer = { id: "chofer", cargo: "CHOFER" };
const hace = (horas) => new Date(Date.now() - horas * 3600000);
const local = (date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome", dateStyle: "short", timeStyle: "short" }).format(date).replace(" ", "T");
const nuevoServicio = () => ({
  id: "s1",
  codigo: "PRUEBA-1",
  estado: "IN_CONSEGNA",
  driverId: "chofer",
  driver: { id: "chofer", nombre: "Chofer", apellido: "Prueba" },
  vehicleId: "v1",
  vehicle: { id: "v1", targa: "AA000AA" },
  fechaServicio: hace(3),
  fechaRetiro: hace(3),
  spedizzione: "DHL",
  extrasPiazzaZona: "MILANO",
  kilometros: 145,
  stops: [],
  files: [],
  mancatos: [],
  combustibles: [],
  continuaciones: [],
  kmReclamoEstado: null,
  kmReclamo: null,
});

const declaracion = () => ({ km: 150, esperaHoras: 0.5, salida: hace(3), fin: hace(1), hasta: "Genova" });

test("anular sin km pide los km; declarados no cuentan; aprobados entran en el pago", async () => {
  fila = nuevoServicio();
  await anularRecordForActor(admin, "s1", { kmRecorridos: 0 });
  assert.equal(fila.estado, "ANNULLATO");
  assert.equal(fila.kmReclamoEstado, "POR_DECLARAR");
  assert.equal(wasWorked(fila), false);

  await declararKmForActor(chofer, "s1", declaracion());
  assert.equal(fila.kmReclamoEstado, "POR_APROBAR");
  assert.equal(fila.kmReclamo.declarado.km, 150);
  assert.equal(fila.anuladoAt ?? null, null);
  assert.equal(wasWorked(fila), false);

  // La oficina no puede saltarse la revision cargando km por "Anular".
  await assert.rejects(anularRecordForActor(admin, "s1", { kmRecorridos: 10 }), /Finanzas > Km/);
  // Corregir sin motivo no se puede.
  await assert.rejects(aprobarReclamoForActor(admin, "s1", { km: 140 }), /motivo/);

  await aprobarReclamoForActor(admin, "s1", { km: 140, motivo: "Segun el GPS" });
  assert.equal(fila.kmReclamoEstado, "APROBADO");
  assert.equal(fila.horasEstado, "APROBADAS");
  assert.equal(fila.tiempoEspera, 0.5);
  assert.equal(fila.kilometros, 70);
  assert.equal(wasWorked(fila), true);
  assert.equal(computeServicePay(fila).km, 140);
  await assert.rejects(aprobarReclamoForActor(admin, "s1", {}), /ya fueron aprobados/);
});

test("rechazados no cuentan; el chofer no declara fuera de plazo ni lo de otro", async () => {
  fila = nuevoServicio();
  await anularRecordForActor(admin, "s1", { kmRecorridos: 0 });
  await assert.rejects(declararKmForActor({ id: "otro", cargo: "CHOFER" }, "s1", declaracion()), /asignado/);
  await declararKmForActor(chofer, "s1", declaracion());
  await assert.rejects(rechazarReclamoForActor(chofer, "s1", { motivo: "no" }), /Admin y Responsables/);
  await rechazarReclamoForActor(admin, "s1", { motivo: "El vehiculo no salio" });
  assert.equal(fila.kmReclamoEstado, "RECHAZADO");
  assert.equal(wasWorked(fila), false);

  fila = nuevoServicio();
  await anularRecordForActor(admin, "s1", { kmRecorridos: 0 });
  fila.kmReclamo.plazoAt = hace(1).toISOString();
  await assert.rejects(declararKmForActor(chofer, "s1", declaracion()), /48 horas/);
});

test("los km que anota la oficina cuentan directo", async () => {
  fila = nuevoServicio();
  await anularRecordForActor(admin, "s1", { kmRecorridos: 100 });
  assert.equal(fila.kmReclamoEstado, null);
  assert.equal(wasWorked(fila), true);
  assert.equal(computeServicePay(fila).km, 100);
});

const reprogramadoSinKm = () => ({ ...nuevoServicio(), estado: "RISCHEDULATO", kilometros: 40, comentarios: "nota anterior", reprogramadoAt: null, reprogramacion: null, kmReclamoEstado: null, kmReclamo: null });

test("reprogramado sin km: la oficina los anota sin cambiar el estado, y 0 deshace la anotacion", async () => {
  fila = reprogramadoSinKm();
  assert.equal(wasWorked(fila), false);

  await anotarKmReprogramadoForActor(admin, "s1", { kmRecorridos: 30, soloIda: true });
  assert.equal(fila.estado, "RISCHEDULATO");
  assert.equal(fila.reprogramacion.kmHechos, 60);
  assert.equal(fila.reprogramadoAt.getTime(), fila.fechaServicio.getTime());
  assert.equal(wasWorked(fila), true);
  assert.match(fila.comentarios, /nota anterior\nKm anotados por la oficina: el chofer hizo 60 km\./);

  await anotarKmReprogramadoForActor(admin, "s1", { kmRecorridos: 0 });
  assert.equal(fila.reprogramadoAt, null);
  assert.equal(fila.reprogramacion, null);
  assert.equal(fila.kilometros, 40);
  assert.equal(fila.comentarios, "nota anterior");
});

test("reprogramado desde el sistema: se corrigen los km sin perder el servicio nuevo, y no se ponen en 0", async () => {
  fila = { ...reprogramadoSinKm(), reprogramadoAt: hace(2), reprogramacion: { nuevoId: "s2", kmPlanificados: 80, kmHechos: 10 } };
  await anotarKmReprogramadoForActor(admin, "s1", { kmRecorridos: 25 });
  assert.equal(fila.reprogramacion.nuevoId, "s2");
  assert.equal(fila.reprogramacion.kmPlanificados, 80);
  assert.equal(fila.reprogramacion.kmHechos, 25);
  assert.equal(fila.reprogramacion.anotadoEnOficina, undefined);
  await assert.rejects(anotarKmReprogramadoForActor(admin, "s1", { kmRecorridos: 0 }), /mas de 0/);
});

test("km de un reprogramado: solo la oficina, solo reprogramados y no si hay un reclamo por aprobar", async () => {
  fila = reprogramadoSinKm();
  await assert.rejects(anotarKmReprogramadoForActor(chofer, "s1", { kmRecorridos: 10 }), /Solo Admin/);
  await assert.rejects(anotarKmReprogramadoForActor(admin, "s1", { kmRecorridos: 0 }), /mas de 0/);
  fila.kmReclamoEstado = "POR_APROBAR";
  await assert.rejects(anotarKmReprogramadoForActor(admin, "s1", { kmRecorridos: 10 }), /Finanzas > Km/);
  fila = { ...reprogramadoSinKm(), estado: "ANNULLATO" };
  await assert.rejects(anotarKmReprogramadoForActor(admin, "s1", { kmRecorridos: 10 }), /reprogramado/);
});

test("la cola de horas respeta el area del responsable y ademas deja fuera los km sin aprobar", async () => {
  const { findRecordsByHorasEstado, countRecordsByHorasEstado } = await import("../src/models/record.model.js");
  const consultas = [];
  modelo("record", { findMany: async ({ where }) => (consultas.push(where), []), count: async ({ where }) => (consultas.push(where), 0) });
  const area = { AND: [{ id: { in: [] } }] };
  await findRecordsByHorasEstado({ estados: ["PENDIENTE"], spedizzioneFilter: area });
  await countRecordsByHorasEstado({ estado: "PENDIENTE", spedizzioneFilter: area });
  for (const where of consultas) {
    assert.deepEqual(where.AND[0], area.AND[0]);
    assert.equal(where.AND.length, 2);
  }
  assert.equal(consultas.length, 2);
});
