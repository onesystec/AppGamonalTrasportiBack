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
  COLLEGAMENTI_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
});

const { default: sharp } = await import("sharp");
const { prisma } = await import("../src/config/prisma.js");
const { r2Client } = await import("../src/config/r2.js");
const { encryptSecret } = await import("../src/utils/secretBox.js");
const { pideFirma } = await import("../src/constants/pruebaEntrega.js");
const { guardarPruebaEntrega, prepararFirma, pruebasPendientes } = await import("../src/services/pruebaEntrega.service.js");
const { sincronizza } = await import("../src/services/collegamentoInvio.service.js");
const { ricezioneSchema } = await import("../src/validators/pruebaEntrega.validator.js");
const { servizioRemotoSchema } = await import("../src/validators/collegamento.validator.js");

// R2 en memoria.
const archivos = new Map();
r2Client.send = async (cmd) => {
  const { Key, Body } = cmd.input;
  if (cmd.constructor.name === "PutObjectCommand") archivos.set(Key, Body);
  else if (cmd.constructor.name === "DeleteObjectCommand") archivos.delete(Key);
  else return { Body: { transformToByteArray: async () => new Uint8Array(archivos.get(Key)) } };
  return {};
};

// La otra app: se anota cada llamada; "respuestas" permite simular fallos.
const llamadas = [];
let respuestas = [];
globalThis.fetch = async (url, { body, headers }) => {
  const u = new URL(url);
  llamadas.push({ path: u.pathname.split("/servizi/")[1] ?? u.pathname.split("/").pop(), query: u.search, tipo: headers["Content-Type"], body: Buffer.isBuffer(body) ? body : JSON.parse(body) });
  const status = respuestas.shift() ?? 200;
  return { ok: status < 400, status, json: async () => (status < 400 ? { data: { ok: true } } : { message: "no" }) };
};

let record;
let solicitud;
let pruebas;
const reiniciar = ({ servicioRemoto = "DHL", servicio = "DHL_MILANO", estado = "RITIRATO" } = {}) => {
  llamadas.length = 0;
  respuestas = [];
  archivos.clear();
  pruebas = new Map();
  record = { id: "r1", codigo: "DHL-1", destinazione: "Monza", estado, driverId: "a", continuaciones: [] };
  solicitud = { id: "s1", recordId: "r1", recordRemotoId: "remoto-1", collegamentoId: "c1", servicio, servicioRemoto, ultimoEnviado: null };
};
const collegamento = { id: "c1", stato: "ATTIVO", ruolo: "CLIENTE", remotoUrl: "https://piazza.example", remotoId: "abc", tokenUscente: encryptSecret("token"), vehiculosCondivisos: [] };

prisma.record.findUnique = async () => record;
prisma.solicitudServicio.findFirst = async () => ({ ...solicitud, collegamento, record: { id: record.id, estado: record.estado, aplicativo: record.aplicativo, driver: { nombre: "Ana", apellido: "Uno" }, vehicle: null } });
prisma.solicitudServicio.updateMany = async ({ data }) => Object.assign(solicitud, data) && { count: 1 };
prisma.collegamento.update = async () => ({});
prisma.pruebaEntrega.findUnique = async ({ where }) => pruebas.get(where.recordId) ?? null;
prisma.pruebaEntrega.create = async ({ data }) => (pruebas.set(data.recordId, { enviadaAt: null, ...data }), data);
prisma.pruebaEntrega.update = async ({ data }) => Object.assign(pruebas.get("r1"), data);

const chofer = { id: "a", cargo: "CHOFER" };
const lienzo = () => sharp({ create: { width: 600, height: 190, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } });
const firma = async () => ({ buffer: await lienzo().composite([{ input: { create: { width: 200, height: 6, channels: 4, background: "#111827" } } }]).png().toBuffer() });
const sinEsperas = { esperas: [] };

test("solo DHL pide firma; sin el campo de la otra app se reconoce por el area", () => {
  assert.equal(pideFirma({ servicioRemoto: "DHL", servicio: "EXTRA_PIAZZA" }), true);
  assert.equal(pideFirma({ servicioRemoto: "AB_SERVICE", servicio: "DHL_MILANO" }), false);
  assert.equal(pideFirma({ servicioRemoto: null, servicio: "DHL_ROMA" }), true);
  assert.equal(pideFirma({ servicioRemoto: null, servicio: "AB_SERVICE" }), false);
  assert.equal(servizioRemotoSchema.parse({ recordId: "x", destinazione: "M", eta: "2026-12-30", servicio: "DHL" }).servicio, "DHL");
});

test("la firma se guarda en WebP sobre blanco; lo vacio o lo que no es imagen se rechaza", async () => {
  const webp = await prepararFirma((await firma()).buffer);
  const info = await sharp(webp).metadata();
  assert.deepEqual([info.format, info.hasAlpha], ["webp", false]);
  assert.ok(webp.length < 100 * 1024);
  await assert.rejects(async () => prepararFirma(await lienzo().png().toBuffer()), /vacia/);
  await assert.rejects(prepararFirma(Buffer.from("no soy una imagen")), /no es una imagen/);
});

test("validacion: nombre y apellido con firma; sin firma hace falta el motivo", async () => {
  reiniciar();
  assert.equal(ricezioneSchema.safeParse({ recibidoPor: "x".repeat(121) }).success, false);
  assert.equal(ricezioneSchema.safeParse({ motivo: "PORQUE_SI" }).success, false);
  await assert.rejects(async () => guardarPruebaEntrega(chofer, "r1", { recibidoPor: "Mario" }, await firma()), /nombre y apellido/);
  await assert.rejects(guardarPruebaEntrega(chofer, "r1", { recibidoPor: "Mario Rossi" }), /motivo/);
  assert.equal(pruebas.size, 0);
  await assert.rejects(pruebasPendientes({ id: "otro", cargo: "CHOFER" }, "r1"), /permisos/);
});

test("se pide una sola vez, y nunca en otros servicios", async () => {
  reiniciar();
  assert.equal((await pruebasPendientes(chofer, "r1")).length, 1);
  assert.deepEqual(await guardarPruebaEntrega(chofer, "r1", { recibidoPor: "Mario Rossi" }, await firma()), { guardada: true });
  assert.equal((await pruebasPendientes(chofer, "r1")).length, 0);
  assert.deepEqual(await guardarPruebaEntrega(chofer, "r1", { motivo: "ABSENT" }), { guardada: false });
  assert.equal(pruebas.get("r1").recibidoPor, "Mario Rossi");
  reiniciar({ servicioRemoto: "AB_SERVICE", servicio: "AB_SERVICE" });
  assert.equal((await pruebasPendientes(chofer, "r1")).length, 0);
});

test("primero la firma y despues CONSEGNATO con el nombre; reintentar no la duplica", async () => {
  reiniciar();
  await guardarPruebaEntrega(chofer, "r1", { recibidoPor: "Mario Rossi" }, await firma());
  record.estado = "CONSEGNATO";

  // La otra app no responde a la firma: tampoco se manda el estado.
  respuestas = [503];
  await assert.rejects(sincronizza({ recordId: "r1" }, sinEsperas));
  assert.equal(llamadas.length, 1);
  const primera = llamadas[0];

  // Llega la firma pero falla el estado: al reintentar va la firma con el mismo id.
  llamadas.length = 0;
  respuestas = [200, 503];
  await assert.rejects(sincronizza({ recordId: "r1" }, sinEsperas));
  assert.equal(pruebas.get("r1").enviadaAt, null);

  llamadas.length = 0;
  await sincronizza({ recordId: "r1" }, sinEsperas);
  assert.equal(llamadas.length, 2);
  assert.equal(llamadas[0].path, `remoto-1/bolle/${pruebas.get("r1").id}`);
  assert.equal(llamadas[0].path, primera.path);
  assert.deepEqual([llamadas[0].query, llamadas[0].tipo], ["?tipoArchivo=FIRMA", "image/webp"]);
  assert.deepEqual(llamadas[1].body, { recordId: "remoto-1", tipo: "AGGIORNAMENTO", estado: "CONSEGNATO", autista: "Ana Uno", targa: null, ricevutoDa: "Mario Rossi", motivoSenzaFirma: null });
  assert.ok(pruebas.get("r1").enviadaAt);

  // Ya enviado: no se repite nada.
  llamadas.length = 0;
  await sincronizza({ recordId: "r1" }, sinEsperas);
  assert.equal(llamadas.length, 0);
});

test("si la otra app rechaza la firma, la entrega se avisa igual y sin datos personales en el log", async () => {
  reiniciar();
  await guardarPruebaEntrega(chofer, "r1", { recibidoPor: "Mario Rossi" }, await firma());
  record.estado = "CONSEGNATO";
  respuestas = [400];
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args.join(" "));
  try {
    await sincronizza({ recordId: "r1" }, sinEsperas);
  } finally {
    console.error = original;
  }
  assert.equal(llamadas[1].body.ricevutoDa, "Mario Rossi");
  assert.ok(logs.length && logs.every((l) => !l.includes("Mario")));
});

test("nadie firmo: solo el motivo, sin archivo; sin prueba, el aviso es el de siempre", async () => {
  reiniciar();
  await guardarPruebaEntrega(chofer, "r1", { motivo: "CONCIERGE" });
  record.estado = "CONSEGNATO";
  await sincronizza({ recordId: "r1" }, sinEsperas);
  assert.equal(llamadas.length, 1);
  assert.deepEqual([llamadas[0].body.ricevutoDa, llamadas[0].body.motivoSenzaFirma], [null, "CONCIERGE"]);

  reiniciar({ estado: "CONSEGNATO" });
  await sincronizza({ recordId: "r1" }, sinEsperas);
  assert.deepEqual(Object.keys(llamadas[0].body).sort(), ["autista", "estado", "recordId", "targa", "tipo"]);
});

test("el Milano N / Roma N de Gamonal viaja en el aviso de los DHL, y se repite si cambia", async () => {
  reiniciar({ estado: "IN_SOSPESO" });
  record.aplicativo = "MILANO_5";
  await sincronizza({ recordId: "r1" }, sinEsperas);
  assert.equal(llamadas[0].body.aplicativo, "MILANO_5");

  llamadas.length = 0;
  await sincronizza({ recordId: "r1" }, sinEsperas);
  assert.equal(llamadas.length, 0);

  record.aplicativo = "ROMA_2";
  await sincronizza({ recordId: "r1" }, sinEsperas);
  assert.equal(llamadas[0].body.aplicativo, "ROMA_2");

  for (const caso of [{ servicioRemoto: "AB_SERVICE", servicio: "AB_SERVICE" }, {}]) {
    reiniciar({ ...caso, estado: "IN_SOSPESO" });
    if (caso.servicio) record.aplicativo = "MILANO_5";
    await sincronizza({ recordId: "r1" }, sinEsperas);
    assert.equal("aplicativo" in llamadas[0].body, false);
  }
});
