import assert from "node:assert/strict";
import test from "node:test";
import { buildEvent, entidadDeUsuario, hubEventsConfigured, hubEventsUrl, pick, quienEs, signBody, verifyHubSignature } from "../src/utils/hubEvents.js";

test("los avisos al hub solo se mandan si HUB_URL y HUB_EVENTS_KEY estan definidos", () => {
  assert.equal(hubEventsConfigured(undefined, undefined), false);
  assert.equal(hubEventsConfigured("https://hub.it", ""), false);
  assert.equal(hubEventsConfigured("https://hub.it", "clave"), true);
  assert.equal(hubEventsUrl("https://hub.it/"), "https://hub.it/api/v1/eventos");
});

test("solo se envian los campos permitidos: nunca contrasenas ni tokens", () => {
  const out = pick({ id: 7, nombre: "Ana", apellido: "P", password: "secreto", token: "x", estado: "ACTIVO" }, ["id", "nombre", "estado"]);
  assert.deepEqual(out, { id: 7, nombre: "Ana", estado: "ACTIVO" });
  assert.equal(pick(null, ["id"]), null);
  assert.equal(pick({ password: "x" }, ["id"]), null);
});

test("el evento sale en el formato del hub", () => {
  const e = buildEvent({
    entidad: "chofer", entidadId: 7, accion: "editar", actor: { email: "ana@x.it" }, despues: { id: 7, nombre: "Ana", password: "no" },
    camposEnviados: ["numeroCelular"], id: "trasporti-1", fecha: new Date("2026-06-10T10:00:00Z"),
  });
  assert.equal(e.app, "trasporti");
  assert.equal(e.entidadId, "7");
  assert.equal(e.usuario, "ana@x.it");
  assert.deepEqual(e.despues, { id: 7, nombre: "Ana" });
  assert.deepEqual(e.detalles, { camposEnviados: ["numeroCelular"] });
  assert.equal(e.fecha, "2026-06-10T10:00:00.000Z");
});

test("quien hizo el cambio y el tipo de usuario", () => {
  assert.equal(quienEs({ nombre: "Ana", apellido: "Perez" }), "Ana Perez");
  assert.equal(quienEs(null), null);
  assert.equal(entidadDeUsuario({ cargo: "CHOFER" }), "chofer");
  assert.equal(entidadDeUsuario({ cargo: "ADMIN" }), "usuario");
});

test("la firma del hub se verifica y caduca", () => {
  const secret = "s".repeat(30);
  const now = Date.UTC(2026, 5, 10, 12);
  const ts = String(Math.floor(now / 1000));
  const body = '{"evento":{}}';
  assert.deepEqual(verifyHubSignature(secret, ts, signBody(secret, ts, body), body, now), { ok: true });
  assert.equal(verifyHubSignature(secret, ts, signBody(secret, ts, body), body + " ", now).ok, false);
  assert.equal(verifyHubSignature(secret, String(Math.floor(now / 1000) - 600), signBody(secret, String(Math.floor(now / 1000) - 600), body), body, now).motivo, "fecha_fuera");
  assert.equal(verifyHubSignature(secret, null, null, body, now).motivo, "sin_datos");
});
