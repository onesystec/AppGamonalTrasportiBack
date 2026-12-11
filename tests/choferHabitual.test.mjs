import assert from "node:assert/strict";
import test from "node:test";
import { estimarHabitual } from "../src/utils/choferHabitual.js";

const ana = { id: "a", nombre: "Ana", apellido: "Perez" };
const luis = { id: "l", nombre: "Luis", apellido: "Gil" };
const f = (s) => new Date(`${s}T10:00:00Z`);

test("chofer habitual: el que mas dias distintos uso el vehiculo (varios servicios el mismo dia cuentan uno)", () => {
  const r = estimarHabitual([
    { driver: luis, fecha: f("2026-12-01") }, { driver: luis, fecha: new Date("2026-12-01T18:00:00Z") },
    { driver: ana, fecha: f("2026-12-02") }, { driver: ana, fecha: f("2026-12-03") }, { driver: ana, fecha: f("2026-12-04") },
  ]);
  assert.equal(r.nombre, "Ana Perez");
  assert.equal(r.dias, 3);
  assert.equal(r.diasConUso, 4);
  assert.equal(r.ultimoUso.toISOString().slice(0, 10), "2026-12-04");
});

test("chofer habitual: empate gana el que lo uso mas recientemente; sin usos no hay estimacion", () => {
  const r = estimarHabitual([{ driver: ana, fecha: f("2026-11-01") }, { driver: luis, fecha: f("2026-11-20") }]);
  assert.equal(r.choferId, "l");
  assert.equal(estimarHabitual([]), null);
  assert.equal(estimarHabitual([{ driver: null, fecha: f("2026-11-01") }]), null);
});
