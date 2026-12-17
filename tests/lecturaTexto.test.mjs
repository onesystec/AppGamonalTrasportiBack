import assert from "node:assert/strict";
import test from "node:test";
import { combinarLectura, completarConMemoria, elegirEjemplos, lugaresConocidos } from "../src/services/lecturaTexto.js";
import { parseMercancia, parseServicioTexto } from "../src/services/servicioTexto.service.js";

const now = new Date("2026-12-17T20:00:00Z");
const leer = (texto, ia = null, conocidos = []) => {
  const reglas = parseServicioTexto(texto, { servicio: "EXTRA_PIAZZA", now });
  return combinarLectura({ reglas, mercancia: parseMercancia(reglas.descripcion), ia, texto, conocidos, now });
};
const ia = (valores, dudosos = []) => ({ valores, dudosos, modelo: "x" });

test("la IA completa lo que las reglas no entienden y se quitan los avisos resueltos", () => {
  const texto = "S20602879\nDomani passi da Cordenpharma a Treviglio e porti tutto in aeroporto a Malpensa alle 14";
  const sinIa = leer(texto);
  assert.equal(sinIa.consegna, null);
  assert.ok(sinIa.avisos.some((a) => a.startsWith("Luogo di consegna non trovato")));

  const r = leer(texto, ia({ codigo: "S20602879", ritiro: "Cordenpharma, Treviglio", consegna: "Malpensa Cargo City", dia: "2026-12-18", hora: "14:00" }, ["hora"]));
  assert.equal(r.ritiro, "Cordenpharma, Treviglio");
  assert.equal(r.consegna, "Malpensa Cargo City");
  assert.equal(r.eta.toISOString(), "2026-12-18T13:00:00.000Z");
  assert.ok(!r.avisos.some((a) => a.includes("non trovat") || a.includes("DOMANI")));
  assert.ok(r.avisos.includes("Letto con l'IA. Da controllare: ora."));
});

test("la IA no puede inventar un codigo ni una fecha sin sentido; con dia sin hora se avisa", () => {
  const texto = "Ritiro: Via Roma 1 Milano\nConsegna: Via Po 2 Torino";
  const r = leer(texto, ia({ codigo: "S99999999", dia: "2031-01-01", hora: "09:00" }));
  assert.equal(r.codigo, null);
  assert.equal(r.eta, null);
  const s = leer(texto, ia({ dia: "2026-12-18", hora: null }));
  assert.equal(s.eta, null);
  assert.ok(s.avisos.some((a) => a.startsWith("Il servizio è del 18/12")));
});

test("los lugares ya confirmados completan la direccion solo con el nombre exacto", () => {
  const conocidos = lugaresConocidos([{ final: { ritiro: "Cordenpharma Bergamo SpA, Via Bergamo 121, 24047 Treviglio", consegna: "Malpensa Cargo City" } }]);
  assert.equal(completarConMemoria("CORDENPHARMA BERGAMO SPA", conocidos), "Cordenpharma Bergamo SpA, Via Bergamo 121, 24047 Treviglio");
  assert.equal(completarConMemoria("Cordenpharma Latina", conocidos), "Cordenpharma Latina");
  assert.equal(leer("Ritiro: CORDENPHARMA BERGAMO SPA\nConsegna: Malpensa", null, conocidos).ritiro, "Cordenpharma Bergamo SpA, Via Bergamo 121, 24047 Treviglio");
});

test("como ejemplos van los textos mas parecidos", () => {
  const ejemplos = [{ textoOcr: "ritiro cordenpharma treviglio introduzione mxp" }, { textoOcr: "giro lainate tappe farmacia" }];
  assert.deepEqual(elegirEjemplos("Ritiro Cordenpharma, introduzione MXP", ejemplos, 1), [ejemplos[0]]);
});
