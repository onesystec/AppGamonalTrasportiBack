import assert from "node:assert/strict";
import { test } from "node:test";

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

const { codigoExtraDeTexto, parseServicioTexto } = await import("../src/services/servicioTexto.service.js");
const { codigoLibre } = await import("../src/services/record.service.js");
const { searchRecords } = await import("../src/models/record.model.js");
const { prisma } = await import("../src/config/prisma.js");

const TEXTO = `S20602918

Ritiro merce vostro magazzino san giuliano milanese

Consegna merce DOMANI ALLE 8:
AERONAUTICA MILITARE - UCT EF2000
STRADA PER BELLINZAGO SNC,SNC
Cameri (NO)`;

test("el codigo de un Extra Piazza sale de su texto", () => {
  assert.equal(codigoExtraDeTexto(TEXTO), "S20602918");
  assert.equal(codigoExtraDeTexto("Magazzino: San Giuliano\n*S20602862*\nRitiro: via Roma 1"), "S20602862");
  assert.equal(codigoExtraDeTexto("26WCIMXP0153112\nLAINATE ORE 7.30"), "26WCIMXP0153112");
  assert.equal(codigoExtraDeTexto("S20602375 / S20602381\nRitiro: x"), "S20602375 / S20602381");
  // Con un saludo largo antes, el codigo sigue encontrandose.
  assert.equal(codigoExtraDeTexto("Ciao\nbuongiorno\nper domani\nservizio\nurgente\ngrazie\nRif S20602862"), "S20602862");
  assert.equal(codigoExtraDeTexto("Ritiro: via Roma 1\nConsegna: Cameri"), null);
  assert.equal(parseServicioTexto(TEXTO, { servicio: "EXTRA_PIAZZA" }).codigo, "S20602918");
});

test("un codigo repetido lleva -B, -C", async () => {
  let usados = [];
  prisma.record.findMany = async () => usados.map((codigo) => ({ codigo }));
  assert.equal(await codigoLibre("S20602918"), "S20602918");
  usados = ["S20602918"];
  assert.equal(await codigoLibre("S20602918"), "S20602918-B");
  usados = ["S20602918", "S20602918-B"];
  assert.equal(await codigoLibre("S20602918"), "S20602918-C");
});

test("buscar un codigo tambien mira el texto de origen; un nombre no", async () => {
  const vistos = [];
  prisma.record.findMany = async (args) => (vistos.push(JSON.stringify(args.where)), []);
  prisma.record.count = async () => 0;
  await searchRecords({ q: "S20602918", filters: {} });
  assert.match(vistos.at(-1), /"descripcion":\{"contains":"S20602918"/);
  await searchRecords({ q: "Bellinzago", filters: {} });
  assert.doesNotMatch(vistos.at(-1), /"descripcion"/);
});

test("los antiguos con codigo inventado toman el de su texto", async () => {
  const { rellenarCodigosExtra } = await import("../src/services/codigosExtra.service.js");
  const filas = [
    { id: "1", codigo: "EXTRA_PIAZZA-1798135541383", descripcion: TEXTO },
    { id: "2", codigo: "EXTRA_PIAZZA-1798135541999", descripcion: TEXTO },
    { id: "3", codigo: "EXTRA_PIAZZA-1798135542000", descripcion: "Ritiro: via Roma 1" },
  ];
  const usados = [];
  const cambios = [];
  prisma.record.findMany = async (args) => (args.where.codigo.startsWith === "EXTRA_PIAZZA-" ? filas : usados.map((codigo) => ({ codigo })));
  prisma.record.update = async ({ where, data }) => (usados.push(data.codigo), cambios.push([where.id, data.codigo]));
  assert.equal(await rellenarCodigosExtra(), 2);
  assert.deepEqual(cambios, [["1", "S20602918"], ["2", "S20602918-B"]]);
});
