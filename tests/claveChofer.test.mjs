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

const { prisma } = await import("../src/config/prisma.js");
const { assertResponsableSoloChofer, updateUser } = await import("../src/services/user.service.js");
const { previewFusion } = await import("../src/services/fusionChoferes.service.js");

const cuentas = { chofer: "CHOFER", resp: "ADMIN", jefe: "OWNER", rrhh: "RRHH" };
const guardado = [];
prisma.user.findUnique = async ({ where }) => ({ id: where.id, cargo: cuentas[where.id], estado: "ACTIVO" });
prisma.user.update = async ({ where, data }) => {
  guardado.push({ id: where.id, data });
  return { id: where.id, cargo: cuentas[where.id] };
};

const actor = (id) => ({ id, cargo: cuentas[id] });
const cambiar = (quien, deQuien) => updateUser(actor(quien), deQuien, { password: "ClaveNueva123" });

test("el Responsable cambia la clave de un chofer y se cierran sus sesiones", async () => {
  await cambiar("resp", "chofer");
  const { data } = guardado.at(-1);
  assert.notEqual(data.password, "ClaveNueva123");
  assert.ok(data.passwordChangedAt instanceof Date);
});

test("el Responsable no cambia claves de Admin, Responsables ni RRHH; RRHH no cambia ninguna", async () => {
  cuentas.otroResp = "ADMIN";
  for (const objetivo of ["jefe", "otroResp", "rrhh"]) await assert.rejects(cambiar("resp", objetivo), { statusCode: 403 });
  await assert.rejects(cambiar("rrhh", "chofer"), { statusCode: 403 });
});

test("accesos y fichas duplicadas: el Responsable solo sobre choferes", async () => {
  await assertResponsableSoloChofer(actor("resp"), "chofer");
  await assert.rejects(assertResponsableSoloChofer(actor("resp"), "jefe"), { statusCode: 403 });
  await assert.rejects(previewFusion(actor("resp"), "jefe", "chofer"), { statusCode: 403 });
});
