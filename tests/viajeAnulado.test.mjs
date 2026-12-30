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

const { circuitPoints } = await import("../src/services/rutaEstimada.service.js");

const parada = (direccion, lat, lng) => ({ orden: 0, direccion, lat, lng });
const servicio = (id, orden, extra) => ({
  id,
  codigo: id,
  spedizzione: "DHL",
  extrasPiazzaZona: "MILANO",
  fechaServicio: new Date("2026-12-10T08:00:00Z"),
  compactadoId: "viaje",
  compactadoOrden: orden,
  estado: "CONSEGNATO",
  ...extra,
});
const hecho = servicio("hecho", 0, { stops: [parada("Navetta Settala", 45.45, 9.39)], kilometros: 8 });
const anulado = (extra) => servicio("anulado", 1, { estado: "ANNULLATO", stops: [parada("Navetta Segrate", 45.49, 9.27)], kilometros: 10, ...extra });
const paradas = async (members) => (await circuitPoints(members)).paradas.map((p) => p.direccion);

test("un anulado sin km no entra en el recorrido del viaje", async () => {
  assert.deepEqual(await paradas([hecho, anulado()]), ["Navetta Settala"]);
});

test("un anulado con km si se hizo: sus paradas siguen en el viaje", async () => {
  assert.deepEqual(await paradas([hecho, anulado({ anuladoAt: new Date() })]), ["Navetta Settala", "Navetta Segrate"]);
});

test("aunque el anulado sea el primero del viaje, sus paradas no cuentan", async () => {
  assert.deepEqual(await paradas([anulado({ compactadoOrden: 0 }), { ...hecho, compactadoOrden: 1 }]), ["Navetta Settala"]);
});

test("un anulado suelto sigue mostrando su recorrido en el mapa", async () => {
  assert.deepEqual(await paradas([anulado({ compactadoId: null })]), ["Navetta Segrate"]);
});
