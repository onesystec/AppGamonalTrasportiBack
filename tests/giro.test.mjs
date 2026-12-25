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

const { parseServicioTexto } = await import("../src/services/servicioTexto.service.js");
const { rutaDelGiro } = await import("../src/services/giro.service.js");
const { SALIDA_LAINATE, vuelveAlRetiro } = await import("../src/constants/salidaPorDefecto.js");
const { ensureCircuit } = await import("../src/services/rutaEstimada.service.js");
const { prisma } = await import("../src/config/prisma.js");

const TEXTO = `26WCIMXP0153912
NUOVO SERVIZIO


LAINATE 8.30


PIAZZA1 ATT ORARI TAX

718319310     CONSEGNA    MILANO VIA PONZIO                10 TAX DRY SHIPPER CAR T
718319655     RITIRO MILANO VIA PONZIO BRU      11 TAX                RITORNO DRY SHIPPER
718307277     CONSEGNA    MILANO VIA PONZIO                12            GTC12   S22

718314930     RITIRO ROZZANO         BRU      14.30-15 TAX  CAR-T, EUL GTC12 S4 +IATA + CMS+ TT GIALLO`;

const PARADAS = [
  "Milano Via Ponzio (consegna 718319310 · ore 10 TAX)",
  "Milano Via Ponzio (BRU · ritiro 718319655 · ore 11 TAX)",
  "Milano Via Ponzio (consegna 718307277 · ore 12)",
  "Rozzano (BRU · ritiro 718314930 · ore 14.30-15 TAX)",
];

test("un giro se lee completo: salida de Lainate, hora y una parada por linea", () => {
  const r = parseServicioTexto(TEXTO, { servicio: "EXTRA_PIAZZA", now: new Date("2026-12-24T10:00:00Z") });
  assert.equal(r.ritiro, "Lainate World Courier/Cencora");
  assert.equal(r.ciudad, "Giro (4 tappe)");
  assert.equal(r.paradas.length, 4);
  assert.ok(r.eta, "la hora de 'LAINATE 8.30' cuenta");
});

test("el destino 'Giro (N tappe)' se cambia por las paradas del texto", () => {
  const ruta = rutaDelGiro({ servicio: "EXTRA_PIAZZA", destinazione: "Giro (4 tappe)", descripcion: `Magazzino: Extras Piazza\n${TEXTO}\nRitiro: LAINATE 8.30` });
  assert.deepEqual(ruta.paradas, PARADAS);
  assert.equal(ruta.salida.direccion, "Lainate World Courier/Cencora");
  assert.equal(rutaDelGiro({ servicio: "EXTRA_PIAZZA", destinazione: "Rozzano", descripcion: TEXTO }), null);
  assert.equal(rutaDelGiro({ servicio: "EXTRA_PIAZZA", destinazione: "Giro (4 tappe)", descripcion: "sin lista" }), null);
});

const GIRO = { spedizzione: "EXTRA_PIAZZA", codigo: "26WCIMXP0153912", fechaServicio: new Date("2026-12-28T07:30:00Z") };

test("solo los giros de World Courier desde el 25/12 vuelven al retiro", () => {
  assert.equal(vuelveAlRetiro(GIRO), true);
  assert.equal(vuelveAlRetiro({ ...GIRO, codigo: "26WCIMXP0153912-B" }), true);
  assert.equal(vuelveAlRetiro({ ...GIRO, codigo: "S20602918" }), false);
  assert.equal(vuelveAlRetiro({ ...GIRO, spedizzione: "DHL" }), false);
  assert.equal(vuelveAlRetiro({ ...GIRO, fechaServicio: new Date("2026-12-24T07:30:00Z") }), false);
});

test("el circuito de un giro: zona -> Lainate -> paradas -> Lainate -> zona", async () => {
  // Sin servidor de rutas el circuito se estima en linea recta: aqui importa el orden de los tramos.
  globalThis.fetch = async () => {
    throw new Error("sin red");
  };
  const registro = (codigo) => ({
    id: "r1",
    ...GIRO,
    codigo,
    extrasPiazzaZona: "MILANO",
    estado: "IN_SOSPESO",
    salidaDireccion: SALIDA_LAINATE.direccion,
    salidaLat: SALIDA_LAINATE.lat,
    salidaLng: SALIDA_LAINATE.lng,
    stops: [
      { orden: 0, direccion: "Milano Via Ponzio", lat: 45.478, lng: 9.23 },
      { orden: 1, direccion: "Rozzano", lat: 45.38, lng: 9.15 },
    ],
    files: [],
  });
  let actual;
  prisma.record.findUnique = prisma.record.findFirst = async () => actual;
  prisma.record.findMany = async () => [];
  prisma.record.update = async ({ data }) => ({ ...actual, ...data });

  actual = registro("26WCIMXP0153912");
  const giro = await ensureCircuit("r1", { force: true });
  assert.deepEqual(
    giro.tramos.map((t) => t.hasta),
    [SALIDA_LAINATE.direccion, "Milano Via Ponzio", "Rozzano", SALIDA_LAINATE.direccion, giro.base.nombre ?? giro.tramos.at(-1).hasta]
  );
  assert.equal(giro.km, Math.round(giro.tramos.reduce((s, t) => s + t.km, 0) * 10) / 10);

  actual = registro("S20602918");
  const normal = await ensureCircuit("r1", { force: true });
  assert.equal(normal.tramos.length, 4);
  assert.ok(giro.km > normal.km);
});
