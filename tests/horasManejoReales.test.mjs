import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NODE_ENV = "test";
Object.assign(process.env, {
  DATABASE_URL: "postgresql://x:y@localhost:5432/none",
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

const { computeServicePay } = await import("../src/services/finanzas.service.js");

// Servicio corto (menos de 200 km): el calculo antiguo lo cuenta por tiempo de ruta, pero las horas de manejo reales son las de los km.
const corto = { fechaServicio: new Date("2026-11-10T09:00:00Z"), fechaRetiro: new Date("2026-11-10T09:00:00Z"), spedizzione: "DHL", kilometros: 54, circuitoKmBase: 120, circuitoMin: 150, driverId: "d1", estado: "CONSEGNATO" };

test("horasManejoKm son los km pagados entre los km por hora, aunque el servicio sea corto", () => {
  const pay = computeServicePay(corto);
  assert.equal(pay.km, 108);
  assert.equal(pay.tiempoRuta, true);
  assert.equal(pay.horasManejo, 2.5, "el calculo antiguo sigue usando el tiempo de ruta");
  assert.equal(pay.horasManejoKm, Math.round((108 / 85) * 100) / 100);
});

test("sin km no hay horas de manejo", () => {
  assert.equal(computeServicePay({ ...corto, kilometros: 0, circuitoKmBase: 0, circuitoMin: 0 }).horasManejoKm, 0);
});
