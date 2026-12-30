// La oficina solo elige el chofer: la matricula la recibe el servicio al aceptarlo y, al terminar, queda anotado con cual se entrego.
// Sin base de datos: las tablas son objetos en memoria y se ejecuta el codigo real de los servicios.
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "postgresql://x:y@localhost:5432/none", JWT_SECRET: "0123456789abcdef0123456789abcdef",
  RESET_PASSWORD_URL: "http://localhost:5173/reset", RESEND_API_KEY: "x", RESEND_FROM_EMAIL: "x@x.io", R2_ACCOUNT_ID: "x", R2_ACCESS_KEY_ID: "x",
  R2_SECRET_ACCESS_KEY: "x", R2_BUCKET_NAME: "x", GOOGLE_MAPS_API_KEY: "x", COLLEGAMENTI_ENCRYPTION_KEY: "k".repeat(40),
  OSRM_BASE_URL: "http://127.0.0.1:9", VALHALLA_BASE_URL: "http://127.0.0.1:9",
});

const { prisma } = await import("../src/config/prisma.js");
const { updateRecordForActor, confirmarRetiroForActor } = await import("../src/services/record.service.js");
const { closeServiceForActor } = await import("../src/services/horas.service.js");
const { exigeBollaEntrega, faltaRetiro } = await import("../src/utils/retiro.js");
const { registrarEntrega } = await import("../src/services/vehiculoHistorial.service.js");

const vehiculos = [
  { id: "v-sin", targa: "SIN-ASIGNAR", modelo: "Sin asignar" },
  { id: "v-a", targa: "AA111AA", modelo: "Ducato", categoria: null },
  { id: "v-b", targa: "BB222BB", modelo: "Master", categoria: null },
];
const chofer = { id: "d1", nombre: "Ana", apellido: "Rossi", cargo: "CHOFER" };
let db;

const vehiculo = (id) => vehiculos.find((v) => v.id === id) ?? null;
const conRelaciones = (r) => r && { ...r, driver: chofer, vehicle: vehiculo(r.vehicleId), vehiculoFinal: vehiculo(r.vehiculoFinalId), stops: [], files: [], continuaciones: [] };
const porTarga = (targa) => vehiculos.find((v) => v.targa === targa) ?? null;

const tablas = {
  record: {
    findUnique: async ({ where }) => conRelaciones(db.records.find((r) => r.id === where.id)) ?? null,
    findMany: async ({ where } = {}) => db.records.filter((r) => (!where?.id?.in || where.id.in.includes(r.id)) && (!where?.driverId || r.driverId === where.driverId)).map(conRelaciones),
    update: async ({ where, data }) => {
      const r = db.records.find((x) => x.id === where.id);
      Object.assign(r, data);
      return conRelaciones(r);
    },
  },
  vehiculo: {
    findUnique: async ({ where }) => (where.id ? vehiculo(where.id) : porTarga(where.targa)),
    findFirst: async ({ where }) => (where.id ? vehiculo(where.id) : porTarga(where.targa)),
    findMany: async () => vehiculos.slice(1),
  },
  declaracionVehiculo: {
    findFirst: async () => db.declaraciones.at(-1) ?? null,
    findMany: async () => db.declaraciones.map((d) => ({ ...d, driver: chofer })),
    create: async ({ data }) => db.declaraciones.push(data),
  },
  recordVehiculoHistorial: { create: async ({ data }) => db.historial.push(data) },
};
const porDefecto = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null, updateMany: async () => ({ count: 0 }), count: async () => 0, groupBy: async () => [], aggregate: async () => ({}), create: async ({ data }) => data, update: async ({ data }) => data, upsert: async ({ create }) => create };
const modelos = Object.keys(prisma).filter((k) => !k.startsWith("$") && !k.startsWith("_") && typeof prisma[k]?.findMany === "function");
for (const nombre of new Set([...modelos, ...Object.keys(tablas)])) {
  Object.defineProperty(prisma, nombre, { value: { ...porDefecto, ...tablas[nombre] }, configurable: true });
}
Object.defineProperty(prisma, "$transaction", { value: async (arg) => (typeof arg === "function" ? arg(prisma) : Promise.all(arg)), configurable: true });

const servicio = (extra = {}) => ({
  id: "r1", codigo: "172599692", estado: "IN_SOSPESO", driverId: chofer.id, vehicleId: "v-sin", vehiculoFinalId: null, aceptacionChofer: "PENDIENTE",
  fechaServicio: new Date("2026-12-17T08:00:00Z"), eta: new Date("2026-12-18T00:04:00Z"), spedizzione: "DHL_MILANO", precioKm: 1, ...extra,
});
const declarar = (id) => db.declaraciones.push({ driverId: chofer.id, targa: vehiculo(id).targa, modelo: vehiculo(id).modelo, fecha: new Date() });
const aceptar = (body = {}) => updateRecordForActor(chofer, "r1", body, { confirmarVehiculo: true });

beforeEach(() => {
  db = { records: [servicio()], declaraciones: [], historial: [] };
});

describe("matricula del servicio", () => {
  test("al aceptar recibe la matricula declarada al entrar y queda anotada como retiro", async () => {
    declarar("v-a");
    await aceptar();
    assert.equal(db.records[0].vehicleId, "v-a");
    assert.equal(db.records[0].aceptacionChofer, "CONFIRMADA");
    assert.deepEqual(db.historial.map((h) => [h.evento, h.targa, h.driverNombre]), [["RETIRO", "AA111AA", "Ana Rossi"]]);
  });

  test("manda la del chofer aunque el servicio trajera otra", async () => {
    db.records = [servicio({ vehicleId: "v-b" })];
    declarar("v-a");
    await aceptar();
    assert.equal(db.records[0].vehicleId, "v-a");
  });

  test("sin vehiculo declarado hay que elegirlo, y el elegido pasa a ser el suyo", async () => {
    await assert.rejects(() => aceptar(), /qué vehículo/);
    await aceptar({ vehicleId: "v-b" });
    assert.equal(db.records[0].vehicleId, "v-b");
    assert.equal(db.declaraciones.at(-1).targa, "BB222BB");
  });

  test("si cambia de vehiculo antes de entregar, se guarda con cual termino", async () => {
    declarar("v-a");
    await aceptar();
    declarar("v-b");
    assert.deepEqual(await registrarEntrega(chofer, ["r1"]), ["v-b"]);
    assert.equal(db.records[0].vehicleId, "v-a");
    assert.equal(db.records[0].vehiculoFinalId, "v-b");
    assert.deepEqual(db.historial.map((h) => [h.evento, h.targa]), [["RETIRO", "AA111AA"], ["ENTREGA", "BB222BB"]]);
  });

  test("sin cambio de vehiculo solo queda anotada la entrega", async () => {
    declarar("v-a");
    await aceptar();
    assert.deepEqual(await registrarEntrega(chofer, ["r1"]), []);
    assert.equal(db.records[0].vehiculoFinalId, null);
    assert.equal(db.historial.at(-1).evento, "ENTREGA");
  });
});

// El almacenamiento de archivos es externo: aqui no se sube nada.
const { S3Client } = await import("@aws-sdk/client-s3");
S3Client.prototype.send = async () => ({});
const foto = { buffer: Buffer.from("%PDF-1.4 bolla"), mimetype: "application/pdf", originalname: "bolla.pdf", size: 14 };

describe("retiro con foto de la bolla", () => {
  const aceptado = (extra = {}) => servicio({ aceptacionChofer: "CONFIRMADA", vehicleId: "v-a", ...extra });

  test("sin foto, sin haber aceptado, de otro chofer o ya cerrado no se confirma", async () => {
    db.records = [aceptado()];
    await assert.rejects(() => confirmarRetiroForActor(chofer, "r1", undefined), /obligatoria/);
    await assert.rejects(() => confirmarRetiroForActor({ ...chofer, id: "d2" }, "r1", foto), /no está asignado a ti/);
    db.records = [servicio()];
    await assert.rejects(() => confirmarRetiroForActor(chofer, "r1", foto), /Acepta el servicio/);
    db.records = [aceptado({ estado: "CONSEGNATO" })];
    await assert.rejects(() => confirmarRetiroForActor(chofer, "r1", foto), /cerrado/);
    assert.equal(db.records[0].retiroConfirmadoAt, undefined);
  });

  test("con la foto queda en camino con la hora del retiro", async () => {
    db.records = [aceptado()];
    await confirmarRetiroForActor(chofer, "r1", foto);
    assert.equal(db.records[0].estado, "IN_CONSEGNA");
    assert.ok(db.records[0].retiroConfirmadoAt instanceof Date);
    assert.equal(db.records[0].retiroPaqueteAt, db.records[0].retiroConfirmadoAt);
  });

  test("no pisa la hora de retiro que puso la oficina", async () => {
    const planificado = new Date("2026-12-17T07:00:00Z");
    db.records = [aceptado({ retiroPaqueteAt: planificado })];
    await confirmarRetiroForActor(chofer, "r1", foto);
    assert.equal(db.records[0].retiroPaqueteAt, planificado);
  });
});

describe("sin retiro confirmado no se termina", () => {
  const enCurso = (extra = {}) => servicio({ aceptacionChofer: "CONFIRMADA", vehicleId: "v-a", estado: "IN_CONSEGNA", ...extra });
  const entregar = () => updateRecordForActor(chofer, "r1", { estado: "CONSEGNATO" });

  test("ni cambiando el estado ni cerrando el servicio", async () => {
    db.records = [enCurso()];
    await assert.rejects(entregar, /Confirma primero el retiro/);
    await assert.rejects(() => closeServiceForActor(chofer, "r1", { esperaMin: 0 }), /Confirma primero el retiro/);
    assert.equal(db.records[0].estado, "IN_CONSEGNA");
  });

  test("con el retiro confirmado se entrega", async () => {
    db.records = [enCurso({ retiroConfirmadoAt: new Date() })];
    await entregar();
    assert.equal(db.records[0].estado, "CONSEGNATO");
  });

  test("no se pide a los servicios de dias anteriores ni a quien recibe de otro chofer", () => {
    assert.equal(faltaRetiro(enCurso()), true);
    assert.equal(faltaRetiro(enCurso({ fechaServicio: new Date("2026-12-16T10:00:00Z") })), false);
    assert.equal(faltaRetiro(enCurso({ servicioOrigenId: "r0" })), false);
  });
});

describe("sin foto de la bolla de entrega no se termina", () => {
  const enCurso = (extra = {}) =>
    servicio({ aceptacionChofer: "CONFIRMADA", vehicleId: "v-a", estado: "IN_CONSEGNA", retiroConfirmadoAt: new Date(), fechaServicio: new Date("2026-12-30T08:00:00Z"), ...extra });
  const entregar = () => updateRecordForActor(chofer, "r1", { estado: "CONSEGNATO" });
  const fotos = (n) => {
    prisma.recordFile.count = async () => n;
  };

  test("ni cambiando el estado ni cerrando el servicio", async () => {
    fotos(0);
    db.records = [enCurso()];
    await assert.rejects(entregar, /foto de la bolla de entrega/);
    await assert.rejects(() => closeServiceForActor(chofer, "r1", { esperaMin: 0 }), /foto de la bolla de entrega/);
    assert.equal(db.records[0].estado, "IN_CONSEGNA");
  });

  test("con la foto subida se entrega", async () => {
    fotos(1);
    db.records = [enCurso()];
    await closeServiceForActor(chofer, "r1", { esperaMin: 0 });
    assert.equal(db.records[0].estado, "CONSEGNATO");
  });

  test("se le pide a quien maneja el servicio, desde el dia en que empieza la regla", () => {
    assert.equal(exigeBollaEntrega(chofer, enCurso()), true);
    assert.equal(exigeBollaEntrega({ id: "jefe", cargo: "OWNER" }, enCurso()), false);
    assert.equal(exigeBollaEntrega(chofer, enCurso({ fechaServicio: new Date("2026-12-29T10:00:00Z") })), false);
  });
});
