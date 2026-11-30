import assert from "node:assert/strict";
import test from "node:test";
import { hubConfigured, hubPositionsUrl, mapHubPositions } from "../src/utils/hubPositions.js";

test("el hub solo se usa si HUB_URL y HUB_API_KEY estan definidos", () => {
  assert.equal(hubConfigured(undefined, undefined), false);
  assert.equal(hubConfigured("https://hub.it", ""), false);
  assert.equal(hubConfigured("", "clave"), false);
  assert.equal(hubConfigured("https://hub.it", "clave"), true);
});

test("la URL del hub se arma sin barras de mas", () => {
  assert.equal(hubPositionsUrl("https://hub.it/"), "https://hub.it/api/v1/positions");
});

test("las posiciones del hub salen en el mismo formato que las de Velocity Fleet", () => {
  const out = mapHubPositions({
    positions: [
      { targa: "ab 123 cd", lat: 45.5, lng: 9.3, speed: 40, speedUnit: "km/h", ignition: true, direction: 90, updatedAt: "2026-01-01T10:00:00Z", provider: "onetrack", stale: false },
      { targa: "SIN-COORD", lat: null, lng: 9 },
    ],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].targa, "AB123CD");
  assert.equal(out[0].ignition, true);
  assert.ok(out[0].updatedAt instanceof Date);
  assert.equal(out[0].speedUnit, "km/h");
});

test("una respuesta rara del hub es un error y no un mapa vacio", () => {
  assert.throws(() => mapHubPositions({}), /inesperada/);
});
