import { test } from "node:test";
import assert from "node:assert/strict";
import { primeraParada, recojoDeclarado, sinEspera, SALIDA_ESPERA_MILANO, SALIDA_DHL_ROMA } from "../src/constants/salidaPorDefecto.js";

test("el cambio vale desde el 1 de diciembre (hora de Roma); lo anterior no se mueve", () => {
  assert.equal(sinEspera("2026-11-30T12:00:00Z"), false);
  assert.equal(sinEspera("2026-11-30T23:30:00Z"), true);
  assert.equal(sinEspera("2026-12-15T12:00:00Z"), true);
});

test("DHL Milano recoge en Via Walter Tobagi y AB Service en AB Service", () => {
  assert.match(recojoDeclarado({ spedizzione: "DHL" }).direccion, /Walter Tobagi/);
  assert.equal(recojoDeclarado({ spedizzione: "AB_SERVICE" }).direccion, "AB Service");
});

test("el deposito de DHL Roma no se confunde con su lugar de espera, que esta al lado", () => {
  assert.equal(recojoDeclarado({ spedizzione: "DHL", extrasPiazzaZona: "ROMA" }).direccion, SALIDA_DHL_ROMA.direccion);
});

test("un lugar de espera nunca es punto de recojo", () => {
  assert.equal(recojoDeclarado({ spedizzione: "EXTRA_PIAZZA" }), null);
  const guardada = { salidaDireccion: SALIDA_ESPERA_MILANO.direccion, salidaLat: SALIDA_ESPERA_MILANO.lat, salidaLng: SALIDA_ESPERA_MILANO.lng };
  assert.equal(recojoDeclarado({ spedizzione: "EXTRA_PIAZZA", ...guardada }), null);
});

test("Extras Piazza: la salida escrita manda y, sin ella, la primera parada", () => {
  const escrita = { spedizzione: "EXTRA_PIAZZA", salidaDireccion: "Lainate", salidaLat: 45.57, salidaLng: 9.02 };
  assert.equal(recojoDeclarado(escrita).direccion, "Lainate");
  const stops = [{ orden: 1, direccion: "B", lat: 2, lng: 2 }, { orden: 0, direccion: "A", lat: 1, lng: 1 }, { orden: 2, direccion: "sin ubicar", lat: null, lng: null }];
  assert.equal(primeraParada(stops).direccion, "A");
  assert.equal(primeraParada([]), null);
});
