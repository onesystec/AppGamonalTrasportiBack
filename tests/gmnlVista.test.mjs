import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { clavesGmnl, PASE_MAX_S, rechazoGmnl, usuarioGmnl, verificarPase } from "../src/utils/gmnlVista.js";

const CLAVE = "clave-de-pruebas-gmnl-0123456789abcdef";
const OTRA = "otra-clave-que-no-es-la-buena-012345678";
const pase = ({ claves = [CLAVE], e = "socio@gamonal.test", exp = Math.floor(Date.now() / 1000) + 3600 } = {}) => {
  const cuerpo = Buffer.from(JSON.stringify({ e, n: "Socio", exp })).toString("base64url");
  return [cuerpo, ...claves.map((k) => createHmac("sha256", `gmnl-vista:${k}`).update(cuerpo).digest("base64url"))].join(".");
};

test("un pase bien firmado y vigente da el correo", () => {
  assert.deepEqual(verificarPase(pase(), [CLAVE]), { email: "socio@gamonal.test", nombre: "Socio" });
});

test("vale si cualquiera de las firmas coincide con cualquiera de las claves", () => {
  assert.ok(verificarPase(pase({ claves: [OTRA, CLAVE] }), [CLAVE]));
  assert.ok(verificarPase(pase({ claves: [CLAVE] }), [OTRA, CLAVE]));
});

test("pases invalidos: otra clave, caducado, demasiado largo, sin correo, manipulado o sin claves", () => {
  const ahora = Math.floor(Date.now() / 1000);
  assert.equal(verificarPase(pase({ claves: [OTRA] }), [CLAVE]), null);
  assert.equal(verificarPase(pase({ exp: ahora - 5 }), [CLAVE]), null);
  assert.equal(verificarPase(pase({ exp: ahora + PASE_MAX_S + 60 }), [CLAVE]), null);
  assert.equal(verificarPase(pase({ e: "" }), [CLAVE]), null);
  assert.equal(verificarPase(`x${pase()}`, [CLAVE]), null);
  assert.equal(verificarPase(pase(), []), null);
  assert.equal(verificarPase(undefined, [CLAVE]), null);
});

test("claves: la propia y las del hub, sin repetir ni aceptar claves cortas", () => {
  assert.deepEqual(clavesGmnl({ GMNL_VISTA_KEY: CLAVE, HUB_WEBHOOK_KEY: ` ${OTRA} `, HUB_EVENTS_KEY: "corta", HUB_SYNC_KEY: CLAVE }), [CLAVE, OTRA]);
  assert.deepEqual(clavesGmnl({}), []);
});

test("la sesion GMNL solo lee y no entra en Recursos Humanos ni nominas", () => {
  assert.equal(rechazoGmnl("GET", "/api/records"), null);
  assert.equal(rechazoGmnl("OPTIONS", "/api/records"), null);
  assert.match(rechazoGmnl("POST", "/api/records"), /solo lectura/);
  assert.match(rechazoGmnl("PATCH", "/api/users/1"), /solo lectura/);
  assert.match(rechazoGmnl("DELETE", "/api/vehiculos/1"), /solo lectura/);
  assert.match(rechazoGmnl("GET", "/api/busta-paga"), /Recursos Humanos/);
  assert.match(rechazoGmnl("GET", "/api/memorandums/5"), /Recursos Humanos/);
  assert.equal(rechazoGmnl("GET", "/api/memorandumsx"), null);
});

test("el usuario GMNL ve como el Admin y no es una cuenta real", () => {
  const u = usuarioGmnl("socio@gamonal.test");
  assert.equal(u.cargo, "OWNER");
  assert.equal(u.id, "gmnl");
  assert.equal(u.gmnl, true);
  assert.equal(u.estado, "ACTIVO");
});
