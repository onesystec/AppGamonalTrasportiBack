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

const { calculateRoute, kmPorElCentro } = await import("../src/services/routing.service.js");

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

test("el tramo que cruza Milan se rodea aunque otra parada este cerca del centro", async () => {
  const original = globalThis.fetch;
  const base = { lat: 45.4232, lng: 9.2935 };
  const lainate = { lat: 45.566, lng: 9.0094 };
  const ponzio = { lat: 45.4785, lng: 9.2275 };
  const ll = (p) => [p.lng, p.lat];
  const porElCentro = [ll(base), [9.21, 45.47], [9.18, 45.47], [9.14, 45.49], ll(lainate)];
  const porFuera = [ll(base), [9.3, 45.54], [9.15, 45.56], ll(lainate)];
  const hastaPonzio = [ll(lainate), [9.1, 45.52], ll(ponzio)];
  const paso = (coordinates) => ({ geometry: { coordinates } });
  globalThis.fetch = async (url) => {
    const json = url.searchParams.get("alternatives")
      ? [
          { distance: 31600, duration: 2520, geometry: { coordinates: porElCentro } },
          { distance: 44000, duration: 2700, geometry: { coordinates: porFuera } },
        ]
      : [{ distance: 54900, duration: 4200, geometry: { coordinates: [...porElCentro, ...hastaPonzio.slice(1)] }, legs: [
          { distance: 31600, duration: 2520, steps: [paso(porElCentro)] },
          { distance: 23300, duration: 1680, steps: [paso(hastaPonzio)] },
        ] }];
    return { ok: true, json: async () => ({ code: "Ok", routes: json }) };
  };
  try {
    assert.ok(kmPorElCentro(porElCentro) > 2);
    const ruta = await calculateRoute([base, lainate, ponzio]);
    assert.equal(ruta.distanciaKm, 67.3);
    assert.equal(ruta.duracionMin, 73);
    assert.deepEqual(ruta.tramos.map((t) => t.distanciaKm), [44, 23.3]);
    assert.deepEqual(ruta.geometria.coordinates, [...porFuera, ...hastaPonzio.slice(1)]);
    assert.equal(ruta.lineas, undefined);
  } finally {
    globalThis.fetch = original;
  }
});

test("saliendo de la ciudad se cambia solo si ahorra bastante ciudad sin tardar mucho mas", async () => {
  const original = globalThis.fetch;
  const ponzio = { lat: 45.4785, lng: 9.2275 };
  const rozzano = { lat: 45.382, lng: 9.155 };
  const ll = (p) => [p.lng, p.lat];
  const porElCentro = [ll(ponzio), [9.2, 45.47], [9.18, 45.455], [9.175, 45.44], [9.17, 45.42], ll(rozzano)];
  const porFuera = [ll(ponzio), [9.27, 45.48], [9.27, 45.41], ll(rozzano)];
  let tardaPorFuera = 1620;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      code: "Ok",
      routes: [
        { distance: 16700, duration: 1500, geometry: { coordinates: porElCentro }, legs: [{ distance: 16700, duration: 1500 }] },
        { distance: 26000, duration: tardaPorFuera, geometry: { coordinates: porFuera } },
      ],
    }),
  });
  try {
    assert.equal((await calculateRoute([ponzio, rozzano])).distanciaKm, 26);
    tardaPorFuera = 2400;
    assert.equal((await calculateRoute([ponzio, rozzano])).distanciaKm, 16.7);
  } finally {
    globalThis.fetch = original;
  }
});
