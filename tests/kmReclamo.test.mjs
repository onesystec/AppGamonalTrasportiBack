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

const { debeAbrirReclamo, haEmpezado, reclamoSinAprobar } = await import("../src/utils/kmReclamo.js");
const { wasWorked } = await import("../src/utils/workedRecords.js");
const { computeServicePay } = await import("../src/services/finanzas.service.js");
const { declararKmSchema } = await import("../src/validators/record.validator.js");

const ahora = new Date("2027-01-12T12:00:00Z").getTime();
const servicio = (extra) => ({
  estado: "IN_SOSPESO",
  driverId: "chofer",
  fechaServicio: new Date("2027-01-12T08:00:00Z"),
  fechaRetiro: new Date("2027-01-12T08:00:00Z"),
  spedizzione: "DHL",
  extrasPiazzaZona: "MILANO",
  kilometros: 100,
  ...extra,
});

test("solo se piden km de un servicio que ya habia empezado y es reciente", () => {
  assert.equal(haEmpezado(servicio(), ahora), true);
  assert.equal(haEmpezado(servicio({ fechaRetiro: new Date("2027-01-13T08:00:00Z") }), ahora), false);
  assert.equal(haEmpezado(servicio({ estado: "RITIRATO", fechaRetiro: null }), ahora), true);
  assert.equal(haEmpezado(servicio({ estado: "IN_CONSEGNA", fechaRetiro: new Date("2026-12-01T08:00:00Z"), fechaServicio: new Date("2026-12-01T08:00:00Z") }), ahora), false);
});

test("sin chofer, en viaje compacto, con traspaso o ya cortado no se pide nada", () => {
  assert.equal(debeAbrirReclamo(servicio(), ahora), true);
  for (const extra of [{ driverId: null }, { compactadoId: "v" }, { servicioOrigenId: "o" }, { continuaciones: [{ id: "c" }] }, { estado: "ANNULLATO" }, { kmReclamoEstado: "RECHAZADO" }]) {
    assert.equal(debeAbrirReclamo(servicio(extra), ahora), false, JSON.stringify(extra));
  }
});

test("un reprogramado no cuenta como trabajado hasta que se aprueban sus km", () => {
  const base = servicio({ estado: "RISCHEDULATO", reprogramadoAt: new Date("2027-01-12T10:00:00Z"), kilometros: 0 });
  for (const kmReclamoEstado of ["POR_DECLARAR", "POR_APROBAR", "RECHAZADO"]) {
    assert.equal(wasWorked({ ...base, kmReclamoEstado }), false, kmReclamoEstado);
  }
  assert.equal(wasWorked({ ...base, kmReclamoEstado: "APROBADO" }), true);
  assert.equal(wasWorked({ ...base, kmReclamoEstado: null }), true);
  // El estado del reclamo no afecta a un servicio que ya no esta cortado.
  assert.equal(reclamoSinAprobar(servicio({ estado: "CONSEGNATO", kmReclamoEstado: "POR_APROBAR" })), false);
});

test("un cortado sin km no paga la ruta guardada", () => {
  const record = servicio({ estado: "RISCHEDULATO", reprogramadoAt: new Date("2027-01-12T10:00:00Z"), kilometros: 0, rutaDistanciaKm: 80 });
  const pago = computeServicePay(record);
  assert.equal(pago.km, 0);
  assert.equal(pago.pagoBase, 0);
});

test("con km aprobados se pagan esos km", () => {
  const record = servicio({ estado: "ANNULLATO", anuladoAt: new Date("2027-01-12T10:00:00Z"), kilometros: 75, kmReclamoEstado: "APROBADO" });
  assert.equal(computeServicePay(record).km, 150);
});

test("para declarar hacen falta km, salida y fin; la foto y el lugar no", () => {
  assert.equal(declararKmSchema.safeParse({ km: 120, salida: "2027-01-12T09:00", fin: "2027-01-12T11:00" }).success, true);
  assert.equal(declararKmSchema.safeParse({ km: 120 }).success, false);
  assert.equal(declararKmSchema.safeParse({ km: -1, salida: "2027-01-12T09:00", fin: "2027-01-12T11:00" }).success, false);
});
