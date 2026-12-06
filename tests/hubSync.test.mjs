import assert from "node:assert/strict";
import test from "node:test";
import { hubAppUrl, hubSyncEnabled, planVehicles, planWorkers } from "../src/utils/hubSync.js";

test("la sincronizacion solo corre con HUB_SYNC=1, HUB_URL y clave", () => {
  assert.equal(hubSyncEnabled(undefined, "https://h", "k"), false);
  assert.equal(hubSyncEnabled("1", "", "k"), false);
  assert.equal(hubSyncEnabled("1", "https://h", ""), false);
  assert.equal(hubSyncEnabled("1", "https://h", "k"), true);
  assert.equal(hubAppUrl("https://h/", "trasporti", "vehiculos"), "https://h/api/v1/apps/trasporti/vehiculos");
});

test("personas: enlaza por correo, actualiza lo que cambia y nunca duplica ni crea", () => {
  const users = [{ id: "u1", nombre: "Ana", apellido: "Perez", numeroCelular: "111", correoElectronico: "Ana@X.it" }];
  const { cambios, sinCuenta } = planWorkers(users, [
    { nombre: "Ana", apellidos: "Perez Gil", telefono: "222", email: "ana@x.it" },
    { nombre: "Ana", apellidos: "Otra", telefono: "9", email: "ANA@x.it" }, // correo repetido: se ignora
    { nombre: "Luis", apellidos: "", telefono: "5", email: "luis@x.it" },
    { nombre: "Sin correo", email: null },
  ]);
  assert.deepEqual(cambios, [{ id: "u1", data: { apellido: "Perez Gil", numeroCelular: "222" } }]);
  assert.deepEqual(sinCuenta.map((s) => s.motivo), ["sin_cuenta", "sin_email"]);
});

test("personas: valores vacios del hub no borran nada", () => {
  const users = [{ id: "u1", nombre: "Ana", apellido: "P", numeroCelular: "111", correoElectronico: "a@x.it" }];
  assert.deepEqual(planWorkers(users, [{ nombre: "", apellidos: "", telefono: "", email: "a@x.it" }]).cambios, []);
});

test("vehiculos: enlaza por targa y no pisa un modelo que ya contiene el del hub", () => {
  const vs = [{ id: "v1", targa: "AB123CD", modelo: "Fiat Ducato" }, { id: "v2", targa: "ZZ999ZZ", modelo: "Sprinter" }];
  const { cambios, sinVehiculo } = planVehicles(vs, [
    { targa: "ab 123 cd", marca: "Fiat", modelo: "Ducato" },
    { targa: "ZZ999ZZ", marca: "Mercedes", modelo: "Vito" },
    { targa: "NN000NN", marca: "X", modelo: "Y" },
  ]);
  assert.deepEqual(cambios, [{ id: "v2", data: { modelo: "Mercedes Vito" } }]);
  assert.deepEqual(sinVehiculo, ["NN000NN"]);
});
