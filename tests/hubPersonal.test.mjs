import { test } from "node:test";
import assert from "node:assert/strict";
import { camposPersonalCambiados, claveDocPersona, DOC_AQUI_A_HUB, DOC_HUB_A_AQUI, docsParaHub, esPersonalInterno, personaParaHub, planDocsPersonal, planPersonal } from "../src/utils/hubPersonal.js";

const HASH = "$2a$12$" + "a".repeat(53);
const u = (x = {}) => ({ id: "u1", nombre: "Ana", apellido: "Rossi", numeroCelular: "333", correoElectronico: "ana@x.it", fechaNacimiento: new Date("1990-01-02"), direccion: null, estado: "ACTIVO", hubId: null, hubClaveVersion: 0, cargo: "CHOFER", ...x });
const h = (x = {}) => ({ id: 10, nombre: "Ana", apellidos: "Rossi", telefono: "333", email: "ana@x.it", fechaNacimiento: "1990-01-02", direccion: null, activo: true, idExterno: null, clave: null, documentos: {}, foto: null, ...x });

test("planPersonal: enlaza por idExterno de la carga inicial y aplica lo que manda GMNL", () => {
  const p = planPersonal([u()], [h({ idExterno: "u1", nombre: "Anna", telefono: "444", direccion: "Via 1" })]);
  assert.equal(p.crear.length, 0);
  assert.deepEqual(p.actualizar[0].data, { hubId: 10, nombre: "Anna", numeroCelular: "444", direccion: "Via 1" });
});

test("planPersonal: enlaza por correo si no hay otro enlace; no toca lo que no cambia", () => {
  const p = planPersonal([u()], [h()]);
  assert.deepEqual(p.actualizar[0].data, { hubId: 10 });
  assert.deepEqual(planPersonal([u({ hubId: 10 })], [h()]).actualizar, []);
});

test("planPersonal: sin apellido o telefono en GMNL se deja el de aqui", () => {
  assert.deepEqual(planPersonal([u({ hubId: 10 })], [h({ apellidos: null, telefono: null })]).actualizar, []);
});

test("planPersonal: crea la cuenta solo con correo libre y contrasena de GMNL", () => {
  const sinClave = planPersonal([], [h({ email: "nuevo@x.it" })]);
  assert.equal(sinClave.crear.length, 0);
  assert.match(sinClave.omitidos[0].motivo, /sin contrasena/);
  const ok = planPersonal([], [h({ email: "Nuevo@x.it", clave: { version: 2, hash: HASH }, fechaNacimiento: null })]);
  assert.equal(ok.crear.length, 1);
  const d = ok.crear[0].data;
  assert.equal(d.password, HASH);
  assert.equal(d.hubClaveVersion, 2);
  assert.equal(d.correoElectronico, "nuevo@x.it");
  assert.equal(d.cargo, "CHOFER");
  assert.equal(d.area, "SIN_ASIGNAR");
  assert.equal(d.fechaNacimiento.toISOString().slice(0, 10), "2000-01-01");
  const ocupado = planPersonal([], [h({ email: "cli@x.it", clave: { version: 1, hash: HASH } })], { todosLosCorreos: [{ id: "c1", correoElectronico: "cli@x.it" }] });
  assert.equal(ocupado.crear.length, 0);
  assert.equal(planPersonal([], [h({ clave: { version: 1, hash: "no-es-bcrypt" }, email: "z@x.it" })]).crear.length, 0);
});

test("planPersonal: contrasena nueva de GMNL solo una vez por version", () => {
  const a = planPersonal([u({ hubId: 10, hubClaveVersion: 1 })], [h({ clave: { version: 2, hash: HASH } })]);
  assert.equal(a.actualizar[0].data.password, HASH);
  assert.equal(a.actualizar[0].data.hubClaveVersion, 2);
  assert.ok(a.actualizar[0].data.passwordChangedAt);
  assert.ok(!a.actualizar[0].campos.includes("password"));
  assert.deepEqual(planPersonal([u({ hubId: 10, hubClaveVersion: 2 })], [h({ clave: { version: 2, hash: HASH } })]).actualizar, []);
});

test("planPersonal: inactivo en GMNL o fuera de la lista -> INACTIVO aqui (nunca se borra); activo otra vez -> ACTIVO", () => {
  const users = [u({ id: "a", hubId: 1 }), u({ id: "b", hubId: 2, correoElectronico: "b@x.it" }), u({ id: "c", hubId: 3, correoElectronico: "c@x.it" }), u({ id: "d", hubId: 4, correoElectronico: "d@x.it" })];
  const p = planPersonal(users, [h({ id: 1, activo: false }), h({ id: 2, email: "b@x.it" }), h({ id: 3, email: "c@x.it" })]);
  assert.deepEqual(p.desactivar.map((x) => x.id).sort(), ["a", "d"]);
  const r = planPersonal([u({ hubId: 10, estado: "INACTIVO" })], [h()]);
  assert.deepEqual(r.actualizar[0].data, { estado: "ACTIVO" });
});

test("planPersonal: freno si habria que desactivar a demasiados o el hub viene vacio", () => {
  const users = Array.from({ length: 8 }, (_, i) => u({ id: `u${i}`, hubId: i + 1, correoElectronico: `u${i}@x.it` }));
  const vacio = planPersonal(users, []);
  assert.equal(vacio.desactivar.length, 0);
  assert.equal(vacio.desactivarFrenado.pendientes.length, 8);
});

test("planPersonal: una cuenta interna sin enlazar se informa como solo aqui", () => {
  const p = planPersonal([u({ correoElectronico: "otro@x.it" })], []);
  assert.deepEqual(p.soloAqui, [{ id: "u1", nombre: "Ana Rossi" }]);
});

test("planPersonal: correo nuevo ocupado por otra cuenta no se cambia", () => {
  const p = planPersonal([u({ hubId: 10 })], [h({ email: "cli@x.it" })], { todosLosCorreos: [{ id: "c1", correoElectronico: "cli@x.it" }, { id: "u1", correoElectronico: "ana@x.it" }] });
  assert.equal(p.actualizar.length, 0);
  assert.match(p.omitidos[0].motivo, /ya lo usa otra cuenta/);
});

test("camposPersonalCambiados: bloquea solo lo que cambia de verdad", () => {
  const user = u({ hubId: 10 });
  assert.deepEqual(camposPersonalCambiados(user, { nombre: "Ana", fechaNacimiento: new Date("1990-01-02"), direccion: "" }), []);
  assert.deepEqual(camposPersonalCambiados(user, { nombre: "Anita", estado: "INACTIVO", password: "x", area: "DHL" }), ["nombre", "estado", "password"]);
  assert.deepEqual(camposPersonalCambiados(user, { correoElectronico: "ANA@x.it" }), []);
});

test("planDocsPersonal: baja lo que cambio, actualiza solo la fecha si el archivo es el mismo, y la foto", () => {
  const f1 = "1".repeat(32), f2 = "2".repeat(32), f3 = "3".repeat(32);
  const users = [{ id: "u1", hubId: 10, imagenPerfilKey: `avatars/u1/avatar-gmnl-${f3}.webp`, documentos: [
    { id: "d1", tipoDocumento: "PATENTE", archivoKey: claveDocPersona("u1", "PATENTE", f1, "application/pdf"), fechaScadenza: new Date("2030-01-01"), updatedAt: "2026-01-01" },
    { id: "d2", tipoDocumento: "SOGGIORNO", archivoKey: "documentos/u1/SOGGIORNO-123.pdf", fechaScadenza: null, updatedAt: "2026-01-01" },
  ] }];
  const hub = [h({ documentos: {
    patente: { firma: f1, mime: "application/pdf", bytes: 10, vence: "2031-05-05" },
    permesso_soggiorno: { firma: f2, mime: "image/webp", bytes: 10, vence: null },
    contratto: { firma: f2, mime: "application/pdf", bytes: 10, vence: null },
  }, foto: { firma: f3, mime: "image/webp", bytes: 5 } })];
  const p = planDocsPersonal(users, hub);
  assert.deepEqual(p.fechas.map((x) => [x.documentoId, x.fechaScadenza.toISOString().slice(0, 10)]), [["d1", "2031-05-05"]]);
  assert.deepEqual(p.descargar.map((d) => [d.tipo, d.documentoId]), [["SOGGIORNO", "d2"], ["CONTRATO", null]]);
});

test("tipos de documento: ida y vuelta entre GMNL y aqui", () => {
  for (const [hub, aqui] of Object.entries(DOC_HUB_A_AQUI)) assert.equal(DOC_AQUI_A_HUB[aqui], hub);
  assert.equal(DOC_HUB_A_AQUI.permesso_soggiorno, "SOGGIORNO");
});

test("carga inicial: datos de la persona y el documento mas reciente de cada tipo", () => {
  assert.deepEqual(personaParaHub(u({ direccion: "Via 2" })), { externoId: "u1", nombre: "Ana", apellido: "Rossi", email: "ana@x.it", telefono: "333", fechaNacimiento: "1990-01-02", direccion: "Via 2", cargo: "CHOFER" });
  const d = docsParaHub([{ id: "a", tipoDocumento: "PATENTE", updatedAt: "2025-01-01" }, { id: "b", tipoDocumento: "PATENTE", updatedAt: "2026-01-01" }, { id: "c", tipoDocumento: "CONTRATO", updatedAt: "2024-01-01" }]);
  assert.deepEqual(d.map((x) => [x.tipoHub, x.id]), [["patente", "b"], ["contratto", "c"]]);
});

test("esPersonalInterno: fuera clientes y la cuenta Sin asignar", () => {
  assert.equal(esPersonalInterno({ cargo: "CLIENTE", correoElectronico: "a@b.it" }, "sin@x"), false);
  assert.equal(esPersonalInterno({ cargo: "CHOFER", correoElectronico: "SIN@x" }, "sin@x"), false);
  assert.equal(esPersonalInterno({ cargo: "OWNER", correoElectronico: "a@b.it" }, "sin@x"), true);
});
