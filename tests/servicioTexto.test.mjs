import assert from "node:assert/strict";
import test from "node:test";
import { parseMercancia, parseServicioTexto } from "../src/services/servicioTexto.service.js";

const TEXTO = `NETAPP ASAP CON APP
PER ORTONA
1 PARTE
ETA 18/12 ORE 01.04
KM 598
ORDER 1169065655
SHIPMENT 172599692
RITIRI 17/12 ENTRO LE 19.40
A CHI ASSEGNO?
@all`;
const now = new Date("2026-12-16T22:53:00Z");
const roma = (d) => d.toLocaleString("sv-SE", { timeZone: "Europe/Rome" }).slice(0, 16);

test("ETA con la fecha antes de la hora", () => {
  const r = parseServicioTexto(TEXTO, { now });
  assert.equal(roma(r.eta), "2026-12-18 01:04");
  assert.equal(r.shipment, "172599692");
  assert.equal(r.orderNumero, "1169065655");
  assert.equal(r.ciudad, "Ortona");
  assert.equal(r.km, 598);
  assert.equal(r.cliente, "NETAPP");
});

test("ETA solo con la hora sigue funcionando, y enero escrito en diciembre", () => {
  assert.equal(roma(parseServicioTexto("HP ASAP\nPER LODI\nETA ORE 13.40", { now }).eta), "2026-12-16 13:40");
  assert.equal(roma(parseServicioTexto("HP ASAP\nPER LODI\nETA 05/01 ORE 9", { now }).eta), "2027-01-05 09:00");
});

test("mercancia: bultos, peso y dimensiones", () => {
  assert.deepEqual(parseMercancia(TEXTO), { bultos: 1, pesoKg: null, dimensiones: null });
  assert.deepEqual(parseMercancia("3 colli\n120 x 80 x 100 cm\nWeight 45,5"), { bultos: 3, pesoKg: 45.5, dimensiones: "120x80x100cm" });
});

test("Extra Piazza: codigo, retiro debajo de la etiqueta y entrega en el aeropuerto", () => {
  const texto = [
    "S20602879",
    "NUOVO SERVIZIO",
    "",
    "STASERA VI PORTERÀ UN MIO AUTISTA QUESTE BOX PER FATE UN SERVIZIO DOMANI",
    "",
    "3X 45X45X45 10 KG L’UNA",
    "",
    "RITIRO MERCE DA INSERIRE NELLE BOX",
    "CORDENPHARMA BERGAMO SPA",
    "VIA BERGAMO 121",
    "TREVIGLIO 24047",
    "RIF: CAMBREX UK + PHARMARON BOSTON + CAMBREX USA",
    "",
    "ATTIVARE LOGGER E MANDARE LE FOTO",
    "",
    "+ INTRODUZIONE MXP",
    "DOCS SACI",
  ].join("\n");
  const r = parseServicioTexto(texto, { servicio: "EXTRA_PIAZZA", now: new Date("2026-12-17T20:00:00Z") });
  assert.equal(r.codigo, "S20602879");
  assert.equal(r.shipment, null);
  assert.equal(r.ritiro, "CORDENPHARMA BERGAMO SPA, VIA BERGAMO 121, TREVIGLIO 24047");
  assert.equal(r.ciudad, "Malpensa Cargo City");
  assert.ok(r.avisos.some((a) => a.includes("DOMANI")));
  assert.deepEqual(parseMercancia(r.descripcion), { bultos: 3, pesoKg: 30, dimensiones: "45X45X45" });
});
