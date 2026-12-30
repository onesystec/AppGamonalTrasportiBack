import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL ??= "postgresql://x:y@localhost:5432/none";
// Con la sincronizacion con GMNL encendida, como en produccion: la flota igualmente se maneja aqui.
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
  HUB_SYNC: "1",
  HUB_URL: "http://127.0.0.1:9",
  HUB_SYNC_KEY: "k".repeat(30),
});

const { prisma } = await import("../src/config/prisma.js");
const { updateVehicleForActor } = await import("../src/services/vehicle.service.js");
const { sincronizarConHub } = await import("../src/services/hubSync.service.js");
const { updateVehicleSchema } = await import("../src/validators/vehicle.validator.js");

const vehiculo = { id: "v1", targa: "GM111AA", modelo: "Furgon", estado: "DISPONIBLE", hubId: 501, kmGmnl: true, kmActual: 1000, createdAt: new Date(), updatedAt: new Date() };
prisma.vehiculo.findUnique = async () => ({ ...vehiculo });
prisma.vehiculo.update = async ({ data }) => Object.assign(vehiculo, data);

test("un vehiculo enlazado con GMNL se edita entero aqui: estado, targa, km y ficha", async () => {
  const data = updateVehicleSchema.parse({ targa: "zz999zz", estado: "FUERA_DE_SERVICIO", kmActual: "2500", marca: "Fiat", anio: "2022", bolloVence: "2027-03-01", notas: "" });
  const r = await updateVehicleForActor("v1", data);
  assert.deepEqual([r.targa, r.estado, r.kmActual, r.marca, r.anio, r.bolloVence, r.notas], ["ZZ999ZZ", "FUERA_DE_SERVICIO", 2500, "Fiat", 2022, "2027-03-01", null]);
  assert.equal(r.gestionadoEnGmnl, undefined);
  assert.throws(() => updateVehicleSchema.parse({ anio: "20222" }));
});

test("la sincronizacion con GMNL ya no lee ni pisa la flota", async () => {
  const pedidos = [];
  globalThis.fetch = async (url) => {
    pedidos.push(String(url));
    throw new Error("sin red");
  };
  await sincronizarConHub({ forzar: true });
  assert.equal(pedidos.some((u) => u.includes("vehiculos")), false);
});
