// Telecamaras rojas de OneTrack: la tolerancia que separa un "posible multa" de un paso que apenas supero el limite.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://x:y@localhost:5432/none";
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
delete process.env.ONETRACK_EVENTS_API_KEY;

const { superaTolerancia, isOnetrackEventsConfigured } = await import("../src/services/onetrackEventos.service.js");

describe("superaTolerancia", () => {
  test("hasta 100 km/h de limite se toleran 5 km/h", () => {
    assert.equal(superaTolerancia({ limitKmh: 50, speedKmh: 55 }), false);
    assert.equal(superaTolerancia({ limitKmh: 50, speedKmh: 56 }), true);
    assert.equal(superaTolerancia({ limitKmh: 90, speedKmh: 91 }), false);
  });
  test("por encima de 100 km/h se tolera el 5%", () => {
    assert.equal(superaTolerancia({ limitKmh: 110, speedKmh: 115 }), false);
    assert.equal(superaTolerancia({ limitKmh: 110, speedKmh: 116 }), true);
  });
});

test("sin la clave la funcion queda apagada", () => {
  assert.equal(isOnetrackEventsConfigured(), false);
});
