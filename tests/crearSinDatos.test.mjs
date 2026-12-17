// La oficina crea servicios aunque falte informacion: nada es obligatorio. Sin base de datos (tablas en memoria, codigo real de los servicios).
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "postgresql://x:y@localhost:5432/none", JWT_SECRET: "0123456789abcdef0123456789abcdef",
  RESET_PASSWORD_URL: "http://localhost:5173/reset", RESEND_API_KEY: "x", RESEND_FROM_EMAIL: "x@x.io", R2_ACCOUNT_ID: "x", R2_ACCESS_KEY_ID: "x",
  R2_SECRET_ACCESS_KEY: "x", R2_BUCKET_NAME: "x", GOOGLE_MAPS_API_KEY: "x", COLLEGAMENTI_ENCRYPTION_KEY: "k".repeat(40),
  OSRM_BASE_URL: "http://127.0.0.1:9", VALHALLA_BASE_URL: "http://127.0.0.1:9",
});

const { prisma } = await import("../src/config/prisma.js");
const { createRecord } = await import("../src/services/record.service.js");
const { createRecordSchema } = await import("../src/validators/record.validator.js");
const { salidaAlConfirmar } = await import("../src/utils/retiro.js");

let creado;
const tablas = {
  user: { findUnique: async () => ({ id: "d-sin" }) },
  vehiculo: { findUnique: async () => ({ id: "v-sin", categoria: null }) },
  client: {
    findFirst: async () => ({ id: "c-sin" }),
    findMany: async () => [{ id: "c-dhl", nombre: "DHL Italia" }, { id: "c-roma", nombre: "DHL Roma" }, { id: "c-ab", nombre: "AB Service" }],
  },
  record: {
    create: async ({ data }) => {
      creado = data;
      return { ...data, id: "r1", stops: [], driver: null, vehicle: null, client: null, files: [], continuaciones: [] };
    },
  },
};
const porDefecto = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null, updateMany: async () => ({ count: 0 }), count: async () => 0, groupBy: async () => [], aggregate: async () => ({}), create: async ({ data }) => data, update: async ({ data }) => data, upsert: async ({ create }) => create };
const modelos = Object.keys(prisma).filter((k) => !k.startsWith("$") && !k.startsWith("_") && typeof prisma[k]?.findMany === "function");
for (const nombre of new Set([...modelos, ...Object.keys(tablas)])) {
  Object.defineProperty(prisma, nombre, { value: { ...porDefecto, ...tablas[nombre] }, configurable: true });
}

const actor = { id: "o1", cargo: "OWNER", nombre: "Olga", apellido: "Bianchi" };
beforeEach(() => {
  creado = null;
});

describe("crear un servicio con datos incompletos", () => {
  test("se puede crear sin nada: queda sin chofer, por completar y sin ETA a la vista", async () => {
    const body = createRecordSchema.parse({ spedizzione: "EXTRA_PIAZZA", stops: [] });
    const res = await createRecord(body, { actor });
    assert.equal(creado.driverId, "d-sin");
    assert.equal(creado.vehicleId, "v-sin");
    assert.equal(creado.clientId, "c-sin");
    assert.match(creado.codigo, /^EXTRA_PIAZZA-\d{13}$/);
    assert.equal(creado.destinazione, "");
    assert.equal(creado.etaPendiente, true);
    assert.equal(res.eta, null);
    assert.equal(res.etaPendiente, true);
  });

  test("sin ETA, el dia es el de la salida", async () => {
    await createRecord(createRecordSchema.parse({ fechaRetiro: "2026-12-20T09:00", stops: [] }), { actor });
    assert.equal(creado.fechaServicio.toISOString(), "2026-12-20T08:00:00.000Z");
    assert.equal(creado.eta.toISOString(), "2026-12-20T22:59:00.000Z");
  });

  test("con ETA se muestra tal cual", async () => {
    const res = await createRecord(createRecordSchema.parse({ eta: "2026-12-20T15:30", codigo: "GT-1", stops: [] }), { actor });
    assert.equal(creado.codigo, "GT-1");
    assert.ok(!creado.etaPendiente);
    assert.equal(res.eta.toISOString(), "2026-12-20T14:30:00.000Z");
  });
});

describe("cliente por defecto y salida del chofer", () => {
  test("DHL Milano y AB Service toman su cliente; DHL Roma queda por completar", async () => {
    await createRecord(createRecordSchema.parse({ spedizzione: "DHL", extrasPiazzaZona: "MILANO", stops: [] }), { actor });
    assert.equal(creado.clientId, "c-dhl");
    await createRecord(createRecordSchema.parse({ spedizzione: "AB_SERVICE", stops: [] }), { actor });
    assert.equal(creado.clientId, "c-ab");
    await createRecord(createRecordSchema.parse({ spedizzione: "DHL", extrasPiazzaZona: "ROMA", stops: [] }), { actor });
    assert.equal(creado.clientId, "c-sin");
  });

  test("la confirmacion marca la salida solo antes de la ETA y sin pisar la que ya tenga", () => {
    const ahora = new Date("2026-12-20T08:00:00Z");
    const eta = new Date("2026-12-20T15:00:00Z");
    assert.deepEqual(salidaAlConfirmar({ eta }, ahora), { fechaRetiro: ahora, fechaServicio: ahora });
    assert.deepEqual(salidaAlConfirmar({ eta, fechaRetiro: ahora }, ahora), {});
    assert.deepEqual(salidaAlConfirmar({ eta: new Date("2026-12-20T07:00:00Z") }, ahora), {});
    assert.deepEqual(salidaAlConfirmar({ eta: new Date("2026-12-23T07:00:00Z") }, ahora), {});
  });
});
