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

const { calculateRoute } = await import("../src/services/routing.service.js");

test("con porTramos la ruta trae la linea de cada tramo", async () => {
  const original = globalThis.fetch;
  const paso = (...coordinates) => ({ geometry: { coordinates } });
  let pedida;
  globalThis.fetch = async (url) => {
    pedida = url;
    const legs = [
      { distance: 1000, duration: 60, steps: [paso([9, 45.5], [9.01, 45.5]), paso([9.01, 45.5], [9.02, 45.5])] },
      { distance: 2000, duration: 120, steps: [paso([9.02, 45.5], [9.03, 45.51])] },
    ];
    return { ok: true, json: async () => ({ code: "Ok", routes: [{ distance: 3000, duration: 180, geometry: { type: "LineString", coordinates: [] }, legs }] }) };
  };
  try {
    const puntos = [{ lat: 45.5, lng: 9 }, { lat: 45.5, lng: 9.02 }, { lat: 45.51, lng: 9.03 }];
    const ruta = await calculateRoute(puntos, { porTramos: true });
    assert.equal(pedida.searchParams.get("steps"), "true");
    assert.deepEqual(ruta.lineas, [[[9, 45.5], [9.01, 45.5], [9.02, 45.5]], [[9.02, 45.5], [9.03, 45.51]]]);
    assert.equal((await calculateRoute(puntos)).lineas, undefined);
    assert.equal(pedida.searchParams.get("steps"), null);
  } finally {
    globalThis.fetch = original;
  }
});
