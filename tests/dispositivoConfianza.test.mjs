// Acceso con huella / Face ID / PIN del dispositivo: activacion con contrasena, token que rota, plazos por cargo y todo lo que
// lo corta (contrasena, cargo, cuenta inactiva, token copiado, la propia persona o el Admin). Pruebas con base LOCAL.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";

const DB = process.env.GAMONAL_TEST_DATABASE_URL ?? "";
const dbOk = /@(localhost|127\.0\.0\.1)[:/]/.test(DB);
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = dbOk ? DB : (process.env.DATABASE_URL ?? "postgresql://x:y@localhost:5432/none");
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

const { motivoInvalido, plazosDispositivo, MAX_DISPOSITIVOS } = await import("../src/services/dispositivoConfianza.service.js");

const DIA = 24 * 60 * 60 * 1000;

describe("acceso con huella: reglas puras", () => {
  const ahora = new Date("2026-11-27T10:00:00Z");
  const hace = (dias) => new Date(ahora.getTime() - dias * DIA);
  const disp = (cargo, extra = {}) => ({ cargo, creadoEn: hace(10), ultimoUso: hace(1), expiraEn: new Date(ahora.getTime() + DIA), revocadoEn: null, ...extra });
  const user = (cargo, extra = {}) => ({ cargo, estado: "ACTIVO", passwordChangedAt: null, ...extra });

  test("plazos: chofer 30 dias sin uso / 90 maximo; oficina y clientes 7 / 30", () => {
    assert.deepEqual(plazosDispositivo("CHOFER"), { inactividadMs: 30 * DIA, maximoMs: 90 * DIA });
    for (const cargo of ["OWNER", "ADMIN", "RRHH", "CLIENTE"]) assert.deepEqual(plazosDispositivo(cargo), { inactividadMs: 7 * DIA, maximoMs: 30 * DIA });
  });

  test("vale mientras se usa dentro del plazo", () => {
    assert.equal(motivoInvalido(disp("CHOFER", { ultimoUso: hace(29) }), user("CHOFER"), ahora), null);
    assert.equal(motivoInvalido(disp("ADMIN", { ultimoUso: hace(6) }), user("ADMIN"), ahora), null);
  });

  test("lo cortan: inactividad, maximo, revocado, cargo distinto y cambio de contrasena", () => {
    assert.equal(motivoInvalido(disp("CHOFER", { ultimoUso: hace(31) }), user("CHOFER"), ahora), "inactivo");
    assert.equal(motivoInvalido(disp("ADMIN", { ultimoUso: hace(8) }), user("ADMIN"), ahora), "inactivo");
    assert.equal(motivoInvalido(disp("CHOFER", { expiraEn: hace(0) }), user("CHOFER"), ahora), "vencido");
    assert.equal(motivoInvalido(disp("CHOFER", { revocadoEn: hace(1) }), user("CHOFER"), ahora), "revocado");
    assert.equal(motivoInvalido(disp("CHOFER"), user("ADMIN"), ahora), "cargo");
    assert.equal(motivoInvalido(disp("CHOFER"), user("CHOFER", { passwordChangedAt: hace(2) }), ahora), "contrasena");
    assert.equal(motivoInvalido(disp("CHOFER"), user("CHOFER", { passwordChangedAt: hace(20) }), ahora), null, "un cambio anterior a la activacion no cuenta");
  });
});

describe("acceso con huella (base local)", { skip: !dbOk && "falta GAMONAL_TEST_DATABASE_URL (localhost)" }, () => {
  const CLAVE = "Clave12345!";
  let server, base, prisma, signToken, hashPassword;
  let owner, chofer, admin;

  const api = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, text };
  };
  const mk = async (cargo, correo) =>
    prisma.user.create({ data: { nombre: cargo, apellido: "Test", area: "DHL", cargo, fechaNacimiento: new Date("1985-01-01"), numeroCelular: "3331234567", correoElectronico: correo, password: await hashPassword(CLAVE) } });
  const sesion = (u) => signToken({ sub: u.id });
  const activar = async (u, nombre = "iPhone de prueba") => {
    const r = await api("POST", "/auth/dispositivos", { token: sesion(u), body: { password: CLAVE, nombre } });
    assert.equal(r.status, 201, r.text);
    return { id: r.body.data.dispositivo.id, token: r.body.data.token };
  };
  const acceder = (d) => api("POST", "/auth/dispositivo/acceso", { body: { dispositivoId: d.id, token: d.token } });

  before(async () => {
    const { default: app } = await import("../src/app.js");
    ({ prisma } = await import("../src/config/prisma.js"));
    ({ signToken } = await import("../src/utils/jwt.js"));
    ({ hashPassword } = await import("../src/utils/password.js"));
    await prisma.$executeRawUnsafe('TRUNCATE "dispositivos_confianza","users" RESTART IDENTITY CASCADE');
    owner = await mk("OWNER", "owner-disp@t.it");
    admin = await mk("ADMIN", "admin-disp@t.it");
    chofer = await mk("CHOFER", "chofer-disp@t.it");
    server = createServer(app);
    await new Promise((r) => server.listen(0, r));
    base = `http://localhost:${server.address().port}`;
  });
  after(async () => {
    server?.close();
    await prisma?.$disconnect();
  });

  test("activarlo pide la contrasena; el token no se guarda en claro", async () => {
    const mal = await api("POST", "/auth/dispositivos", { token: sesion(chofer), body: { password: "otra-clave", nombre: "x" } });
    assert.equal(mal.status, 400, mal.text);
    const sinSesion = await api("POST", "/auth/dispositivos", { body: { password: CLAVE } });
    assert.equal(sinSesion.status, 401);

    const d = await activar(chofer);
    const fila = await prisma.dispositivoConfianza.findUnique({ where: { id: d.id } });
    assert.notEqual(fila.tokenHash, d.token);
    assert.equal(fila.cargo, "CHOFER");
    const dias = (fila.expiraEn - fila.creadoEn) / DIA;
    assert.ok(dias > 89.9 && dias < 90.1, `chofer: maximo 90 dias (${dias})`);
    const lista = await api("GET", "/auth/dispositivos", { token: sesion(chofer) });
    assert.ok(lista.body.data.dispositivos.some((x) => x.id === d.id && x.nombre === "iPhone de prueba"));
    assert.equal(lista.text.includes("tokenHash"), false);
  });

  test("con la huella: da una sesion normal y un token nuevo; el viejo vale solo unos minutos", async () => {
    const d = await activar(chofer);
    const r = await acceder(d);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.data.user.id, chofer.id);
    const me = await api("GET", "/auth/me", { token: r.body.data.token });
    assert.equal(me.status, 200, "la sesion sirve");
    const nuevo = { id: d.id, token: r.body.data.dispositivo.token };
    assert.notEqual(nuevo.token, d.token, "el token rota");

    // Respuesta perdida sin red: el anterior todavia entra dentro de la gracia.
    const reintento = await acceder(d);
    assert.equal(reintento.status, 200, reintento.text);
    const vigente = { id: d.id, token: reintento.body.data.dispositivo.token };
    assert.equal((await acceder(nuevo)).status, 401, "el que se perdio ya no vale");
    assert.equal((await acceder(vigente)).status, 200);
  });

  test("un token viejo usado despues de la gracia: se cortan todos los accesos con huella de la persona", async () => {
    const otro = await activar(admin, "Otro movil");
    const d = await activar(admin);
    const r = await acceder(d);
    assert.equal(r.status, 200, r.text);
    await prisma.dispositivoConfianza.update({ where: { id: d.id }, data: { rotadoEn: new Date(Date.now() - 10 * 60 * 1000) } });
    assert.equal((await acceder(d)).status, 401, "token copiado");
    assert.equal((await acceder({ id: d.id, token: r.body.data.dispositivo.token })).status, 401, "el legitimo tambien cae");
    assert.equal((await acceder(otro)).status, 401, "y los demas moviles de la persona");
  });

  test("plazos: el chofer entra a los 29 dias sin uso y no a los 31; la oficina no a los 8", async () => {
    const d29 = await activar(chofer);
    await prisma.dispositivoConfianza.update({ where: { id: d29.id }, data: { ultimoUso: new Date(Date.now() - 29 * DIA) } });
    assert.equal((await acceder(d29)).status, 200);

    const d31 = await activar(chofer);
    await prisma.dispositivoConfianza.update({ where: { id: d31.id }, data: { ultimoUso: new Date(Date.now() - 31 * DIA) } });
    assert.equal((await acceder(d31)).status, 401);

    const of = await activar(owner);
    await prisma.dispositivoConfianza.update({ where: { id: of.id }, data: { ultimoUso: new Date(Date.now() - 8 * DIA) } });
    assert.equal((await acceder(of)).status, 401);

    const vencido = await activar(chofer);
    await prisma.dispositivoConfianza.update({ where: { id: vencido.id }, data: { expiraEn: new Date(Date.now() - 1000) } });
    assert.equal((await acceder(vencido)).status, 401, "maximo absoluto");
  });

  test("cambiar la contrasena (propia o el Admin) corta el acceso con huella", async () => {
    const u = await mk("CHOFER", "chofer-clave@t.it");
    const d = await activar(u);
    const cambio = await api("POST", "/auth/change-password", { token: sesion(u), body: { currentPassword: CLAVE, newPassword: "Nueva12345!" } });
    assert.equal(cambio.status, 200, cambio.text);
    assert.equal((await acceder(d)).status, 401);

    const u2 = await mk("CHOFER", "chofer-clave2@t.it");
    const d2 = await activar(u2);
    const porAdmin = await api("PATCH", `/users/${u2.id}`, { token: sesion(owner), body: { password: "PorAdmin123!" } });
    assert.equal(porAdmin.status, 200, porAdmin.text);
    assert.equal((await acceder(d2)).status, 401);
  });

  test("cuenta desactivada o cargo cambiado: no entra", async () => {
    const u = await mk("CHOFER", "chofer-inactivo@t.it");
    const d = await activar(u);
    await prisma.user.update({ where: { id: u.id }, data: { estado: "INACTIVO" } });
    assert.equal((await acceder(d)).status, 403);

    const u2 = await mk("CHOFER", "chofer-cargo@t.it");
    const d2 = await activar(u2);
    await prisma.user.update({ where: { id: u2.id }, data: { cargo: "RRHH" } });
    assert.equal((await acceder(d2)).status, 401);
  });

  test("token inventado o de otro dispositivo: 401", async () => {
    const d = await activar(chofer);
    const otro = await activar(admin);
    assert.equal((await acceder({ id: d.id, token: "x".repeat(43) })).status, 401);
    assert.equal((await acceder({ id: d.id, token: otro.token })).status, 401);
  });

  test("'Quitar este dispositivo': lo quita la persona, no puede tocar los de otro", async () => {
    const d = await activar(chofer);
    const ajeno = await activar(admin);
    assert.equal((await api("DELETE", `/auth/dispositivos/${ajeno.id}`, { token: sesion(chofer) })).status, 404);
    assert.equal((await acceder(ajeno)).status, 200, "el del otro sigue");
    assert.equal((await api("DELETE", `/auth/dispositivos/${d.id}`, { token: sesion(chofer) })).status, 204);
    assert.equal((await acceder(d)).status, 401);
  });

  test("el Admin ve y corta los accesos con huella de otra persona; Responsable y chofer no", async () => {
    const u = await mk("CHOFER", "chofer-admin@t.it");
    const d = await activar(u);
    assert.equal((await api("GET", `/users/${u.id}/dispositivos`, { token: sesion(admin) })).status, 403);
    assert.equal((await api("DELETE", `/users/${u.id}/dispositivos`, { token: sesion(chofer) })).status, 403);
    const lista = await api("GET", `/users/${u.id}/dispositivos`, { token: sesion(owner) });
    assert.equal(lista.body.data.dispositivos.length, 1);
    const corte = await api("DELETE", `/users/${u.id}/dispositivos`, { token: sesion(owner) });
    assert.equal(corte.body.data.revocados, 1);
    assert.equal((await acceder(d)).status, 401);
  });

  test(`como mucho ${MAX_DISPOSITIVOS} moviles por persona: al activar otro, el menos usado deja de valer`, async () => {
    const u = await mk("CHOFER", "chofer-tope@t.it");
    const primero = await activar(u, "Movil 0");
    await prisma.dispositivoConfianza.update({ where: { id: primero.id }, data: { ultimoUso: new Date(Date.now() - DIA) } });
    for (let i = 1; i <= MAX_DISPOSITIVOS; i += 1) await activar(u, `Movil ${i}`);
    const lista = await api("GET", "/auth/dispositivos", { token: sesion(u) });
    assert.equal(lista.body.data.dispositivos.length, MAX_DISPOSITIVOS);
    assert.equal((await acceder(primero)).status, 401);
  });
});
