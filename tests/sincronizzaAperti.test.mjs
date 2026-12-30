// Revision masiva de los servicios que vinieron por una conexion (sincronizzaAperti), con la base y la otra app simuladas.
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

const { prisma } = await import("../src/config/prisma.js");
const { encryptSecret } = await import("../src/utils/secretBox.js");
const { sincronizzaAperti } = await import("../src/services/collegamentoInvio.service.js");

// La otra app: se anota a que servicio se aviso y con que estado.
let avisos = [];
globalThis.fetch = async (_url, { body }) => {
  const { recordId, estado } = JSON.parse(body);
  avisos.push(`${recordId}:${estado}`);
  return { ok: true, status: 200, json: async () => ({ data: { ok: true } }) };
};

const collegamento = { id: "c1", stato: "ATTIVO", ruolo: "CLIENTE", remotoUrl: "https://piazza.example", remotoId: "abc", tokenUscente: encryptSecret("token"), vehiculosCondivisos: [] };

// Las solicitudes, en el orden en que la base las devuelve si no se le pide otro.
let filas = [];
const fila = (n, estado, avisado, extra = {}) => {
  const id = `s${String(n).padStart(4, "0")}`;
  return { id, recordId: `r-${id}`, recordRemotoId: `remoto-${id}`, collegamentoId: "c1", estado, ultimoEnviado: avisado ? { estado: avisado, autista: null, targa: null } : null, continuaciones: [], ...extra };
};
const completa = (f) => ({ ...f, collegamento, record: { id: f.recordId, estado: f.estado, driver: null, vehicle: null, continuaciones: f.continuaciones } });

prisma.solicitudServicio.findMany = async ({ where, orderBy, take }) => {
  let res = filas.filter((f) => f.estado !== "ANNULLATO" && (!where.id?.gt || f.id > where.id.gt));
  if (orderBy?.id === "asc") res = [...res].sort((a, b) => a.id.localeCompare(b.id));
  return res.slice(0, take).map(completa);
};
prisma.solicitudServicio.findFirst = async ({ where }) => {
  const f = filas.find((x) => x.id === where.id);
  return f ? completa(f) : null;
};
prisma.solicitudServicio.updateMany = async ({ where, data }) => Object.assign(filas.find((x) => x.id === where.id), data) && { count: 1 };
prisma.collegamento.update = async () => ({});
prisma.pruebaEntrega.findUnique = async () => null;

const revisar = async () => {
  avisos = [];
  await sincronizzaAperti();
  return avisos.sort();
};
const esperado = (f, estado) => `${f.recordRemotoId}:${estado}`;

test("con mas de 200 servicios ya entregados, la entrega recien hecha se avisa igual y sin repetir las otras", async () => {
  filas = Array.from({ length: 250 }, (_, i) => fila(i, "CONSEGNATO", "CONSEGNATO"));
  const nueva = fila(250, "CONSEGNATO", "IN_CONSEGNA");
  filas.push(nueva);
  assert.deepEqual(await revisar(), [esperado(nueva, "CONSEGNATO")]);
  assert.deepEqual(await revisar(), [], "ya avisada: no se repite");
});

test("mas de 200 avisos pendientes salen todos en la misma vuelta", async () => {
  filas = Array.from({ length: 450 }, (_, i) => fila(i, "CONSEGNATO", i % 2 ? "IN_CONSEGNA" : null));
  assert.equal((await revisar()).length, 450);
  assert.deepEqual(await revisar(), []);
});

test("los abiertos se siguen revisando: solo se avisa lo que cambio", async () => {
  const igual = fila(1, "IN_CONSEGNA", "IN_CONSEGNA");
  const cambiado = fila(2, "IN_CONSEGNA", "IN_SOSPESO");
  const reabierto = fila(3, "IN_CONSEGNA", "CONSEGNATO");
  filas = [igual, cambiado, reabierto, fila(4, "ANNULLATO", "IN_SOSPESO")];
  assert.deepEqual(await revisar(), [esperado(cambiado, "IN_CONSEGNA"), esperado(reabierto, "IN_CONSEGNA")]);
});

test("paquete pasado a otro chofer: el original entregado sigue en camino hasta que entrega el ultimo", async () => {
  const pasado = fila(1, "CONSEGNATO", "CONSEGNATO", { continuaciones: [{ traspasoDesde: "Monza" }] });
  filas = [pasado];
  prisma.record.findMany = async ({ where }) =>
    where.servicioOrigenId.in.includes(pasado.recordId) ? [{ id: "tramo", servicioOrigenId: pasado.recordId, estado: "IN_CONSEGNA", driver: null, vehicle: null }] : [];
  assert.deepEqual(await revisar(), [esperado(pasado, "IN_CONSEGNA")]);
});
