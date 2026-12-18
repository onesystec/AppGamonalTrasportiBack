// Tipos de servicio que el Owner deja ver a una app conectada (App Piazza): pruebas sin base (prisma simulado) del filtro, el formato que sale, los limites y los esquemas.
import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NODE_ENV = "test";
Object.assign(process.env, {
  DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://x:y@localhost:5432/none",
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

const { aRegistroCondiviso, impostaAree, rangoMes, registriCondivisi } = await import("../src/services/collegamentoRegistri.service.js");
const { areeSchema, registriRemotiSchema } = await import("../src/validators/collegamento.validator.js");
const { prisma } = await import("../src/config/prisma.js");
const { recordAreaWhere } = await import("../src/utils/areaAccess.js");

const registro = (extra = {}) => ({
  id: "r1",
  codigo: "172076185",
  estado: "IN_CONSEGNA",
  fechaServicio: new Date("2026-12-10T08:00:00Z"),
  eta: new Date("2026-12-10T09:30:00Z"),
  etaPendiente: false,
  destinazione: "Via Italia 9, 20900 Monza MB",
  ciudad: "Monza",
  pais: null,
  shipment: "SHP1",
  orderNumero: "ORD1",
  spedizzione: "DHL",
  extrasPiazzaZona: null,
  updatedAt: new Date("2026-12-10T08:30:00Z"),
  client: { nombre: "DHL" },
  driver: { nombre: "José", apellido: "Guizado", correoElectronico: "jose@x.it" },
  vehicle: { targa: "CV627GV" },
  stops: [{ direccion: "Milano Linate" }, { direccion: "Via Italia 9, 20900 Monza MB" }],
  // Campos economicos y personales que NUNCA deben salir aunque lleguen en la fila:
  precioKm: 1.2,
  kilometros: 40,
  peajes: 8,
  costoHotel: 50,
  ...extra,
});

test("un registro compartido solo lleva datos operativos", () => {
  const r = aRegistroCondiviso(registro());
  assert.deepEqual(Object.keys(r).sort(), [
    "aggiornatoAt", "area", "autista", "cliente", "ciudad", "codigo", "destino", "estado", "eta", "fechaServicio", "id", "orderNumero", "shipment", "tappe", "targa",
  ].sort());
  assert.equal(r.area, "DHL Milano");
  assert.equal(r.autista, "José Guizado");
  assert.equal(r.eta, "2026-12-10T09:30:00.000Z");
  const texto = JSON.stringify(r);
  for (const prohibido of ["precioKm", "peajes", "costoHotel", "kilometros", "jose@x.it"]) assert.ok(!texto.includes(prohibido), prohibido);
});

test("sin chofer ni vehiculo asignados (Sin asignar) no se manda autista ni targa", () => {
  const r = aRegistroCondiviso(registro({ driver: { nombre: "Sin", apellido: "asignar", correoElectronico: "sin-asignar@sistema.interno" }, vehicle: { targa: "SIN-ASIGNAR" } }));
  assert.equal(r.autista, undefined);
  assert.equal(r.targa, undefined);
});

test("sin hora acordada no se inventa la ETA", () => {
  assert.equal(aRegistroCondiviso(registro({ etaPendiente: true })).eta, null);
});

test("si el servicio llego por la conexion lleva el id de la otra app y su ritiro", () => {
  const r = aRegistroCondiviso(registro(), { da: { recordRemotoId: "P-77", ritiro: "Magazzino Piazza" } });
  assert.equal(r.daPiazza, "P-77");
  assert.equal(r.ritiro, "Magazzino Piazza");
  assert.equal(aRegistroCondiviso(registro()).daPiazza, undefined);
});

test("los textos largos se recortan y el area sale de la clasificacion de Registros", () => {
  const r = aRegistroCondiviso(registro({ destinazione: "x".repeat(900), spedizzione: "AB_SERVICE" }));
  assert.equal(r.destino.length, 300);
  assert.equal(r.area, "AB Service");
  assert.equal(aRegistroCondiviso(registro({ spedizzione: "EXTRA_PIAZZA", extrasPiazzaZona: "ROMA" })).area, "Extras Piazza Roma");
});

test("el mes va de dia 1 a dia 1 en hora de Roma (invierno y verano)", () => {
  const dic = rangoMes("2026-12");
  assert.equal(dic.gte.toISOString(), "2026-11-30T23:00:00.000Z");
  assert.equal(dic.lt.toISOString(), "2026-12-31T23:00:00.000Z");
  const jul = rangoMes("2026-07");
  assert.equal(jul.gte.toISOString(), "2026-06-30T22:00:00.000Z");
  assert.equal(jul.lt.toISOString(), "2026-07-31T22:00:00.000Z");
});

test("esquemas: mes valido, limites y solo tipos de servicio conocidos", () => {
  assert.ok(registriRemotiSchema.safeParse({}).success);
  assert.ok(registriRemotiSchema.safeParse({ mese: "2026-12", limite: 200 }).success);
  assert.ok(!registriRemotiSchema.safeParse({ mese: "2026-13" }).success);
  assert.ok(!registriRemotiSchema.safeParse({ limite: 201 }).success);
  assert.ok(areeSchema.safeParse({ areas: [] }).success);
  assert.ok(areeSchema.safeParse({ areas: ["dhl-milano", "ab-service", "piazza-roma"] }).success);
  assert.ok(!areeSchema.safeParse({ areas: ["otra"] }).success);
  assert.ok(!areeSchema.safeParse({}).success);
});

// prisma simulado: se captura la consulta que se haria
const conPrisma = async (parches, fn) => {
  const originales = [];
  for (const [modelo, metodo, impl] of parches) {
    originales.push([modelo, metodo, prisma[modelo][metodo]]);
    prisma[modelo][metodo] = impl;
  }
  try {
    return await fn();
  } finally {
    for (const [modelo, metodo, orig] of originales) prisma[modelo][metodo] = orig;
  }
};

test("la otra app solo recibe los registros de los tipos marcados", async () => {
  let consulta;
  const riga = { id: "c1", stato: "ATTIVO", ruolo: "CLIENTE", areasCondivise: ["dhl-milano", "ab-service"] };
  const res = await conPrisma(
    [
      ["record", "findMany", async (q) => ((consulta = q), [registro()])],
      ["solicitudServicio", "findMany", async () => []],
    ],
    () => registriCondivisi(riga, { mese: "2026-12" })
  );
  assert.deepEqual(consulta.where.AND, recordAreaWhere({ cargo: "ADMIN", areasPermitidas: ["dhl-milano", "ab-service"] }).AND);
  assert.ok(consulta.where.fechaServicio.gte instanceof Date);
  assert.equal(res.registri.length, 1);
  assert.equal(res.nextCursor, null);
});

test("sin ningun tipo marcado no sale ningun registro", async () => {
  let consulta;
  await conPrisma(
    [
      ["record", "findMany", async (q) => ((consulta = q), [])],
      ["solicitudServicio", "findMany", async () => []],
    ],
    () => registriCondivisi({ id: "c1", stato: "ATTIVO", ruolo: "CLIENTE", areasCondivise: [] })
  );
  assert.deepEqual(consulta.where, { AND: [{ id: { in: [] } }] });
});

test("una conexion que no esta activa no puede pedir registros", async () => {
  await assert.rejects(() => registriCondivisi({ id: "c1", stato: "SCOLLEGATO", ruolo: "CLIENTE", areasCondivise: ["dhl-milano"] }), { statusCode: 409 });
});

test("la paginacion avisa si hay mas y devuelve el cursor", async () => {
  const filas = Array.from({ length: 3 }, (_, i) => registro({ id: `r${i}` }));
  const res = await conPrisma(
    [
      ["record", "findMany", async () => filas],
      ["solicitudServicio", "findMany", async () => []],
    ],
    () => registriCondivisi({ id: "c1", stato: "ATTIVO", ruolo: "CLIENTE", areasCondivise: ["dhl-milano"] }, { limite: 2 })
  );
  assert.equal(res.registri.length, 2);
  assert.equal(res.nextCursor, "r1");
});

test("el Owner guarda los tipos sin repetidos y solo en una conexion activa", async () => {
  let guardado;
  const areas = await conPrisma(
    [
      ["collegamento", "findUnique", async () => ({ id: "c1", stato: "ATTIVO" })],
      ["collegamento", "update", async (q) => ((guardado = q), {})],
    ],
    () => impostaAree("c1", ["dhl-milano", "dhl-milano", "ab-service"])
  );
  assert.deepEqual(areas, ["dhl-milano", "ab-service"]);
  assert.deepEqual(guardado, { where: { id: "c1" }, data: { areasCondivise: ["dhl-milano", "ab-service"] } });
  await assert.rejects(() => conPrisma([["collegamento", "findUnique", async () => ({ id: "c1", stato: "IN_ATTESA" })]], () => impostaAree("c1", [])), { statusCode: 409 });
  await assert.rejects(() => conPrisma([["collegamento", "findUnique", async () => null]], () => impostaAree("zz", [])), { statusCode: 404 });
});
