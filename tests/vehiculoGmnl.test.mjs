// Vehiculo que venia enlazado con GMNL: aqui se edita entero y la ficha muestra el chofer habitual estimado.
// Usa la base LOCAL (GAMONAL_TEST_DATABASE_URL a localhost).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";

const DB = process.env.GAMONAL_TEST_DATABASE_URL ?? "";
const dbOk = /@(localhost|127\.0\.0\.1)[:/]/.test(DB);
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = dbOk ? DB : (process.env.DATABASE_URL ?? "postgresql://x:y@localhost:5432/none");
Object.assign(process.env, {
  JWT_SECRET: "0123456789abcdef0123456789abcdef", RESET_PASSWORD_URL: "http://localhost:5173/reset", RESEND_API_KEY: "x", RESEND_FROM_EMAIL: "x@x.io",
  R2_ACCOUNT_ID: "x", R2_ACCESS_KEY_ID: "x", R2_SECRET_ACCESS_KEY: "x", R2_BUCKET_NAME: "x", GOOGLE_MAPS_API_KEY: "x",
  HUB_SYNC: "1", HUB_URL: "http://127.0.0.1:9", HUB_SYNC_KEY: "k".repeat(30),
});

describe("Vehiculo enlazado con GMNL (base local)", { skip: !dbOk && "falta GAMONAL_TEST_DATABASE_URL (localhost)" }, () => {
  let server, base, prisma;
  const ids = {};
  let token;
  const api = async (method, path, body) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  before(async () => {
    const { default: app } = await import("../src/app.js");
    ({ prisma } = await import("../src/config/prisma.js"));
    const { signToken } = await import("../src/utils/jwt.js");
    await prisma.$executeRawUnsafe('TRUNCATE "declaraciones_vehiculo","records","clients","vehiculos","users","configuracion" RESTART IDENTITY CASCADE');
    const mk = (cargo, nombre, correo) =>
      prisma.user.create({ data: { nombre, apellido: "Test", area: "DHL", cargo, fechaNacimiento: new Date("1985-01-01"), numeroCelular: "3331234567", correoElectronico: correo, password: "x" } });
    const owner = await mk("OWNER", "Owner", "owner-gmnl@t.it");
    const ana = await mk("CHOFER", "Ana", "ana-gmnl@t.it");
    const luis = await mk("CHOFER", "Luis", "luis-gmnl@t.it");
    token = signToken({ sub: owner.id });
    const cliente = await prisma.client.create({ data: { nombre: "Cliente gmnl" } });
    const enlazado = await prisma.vehiculo.create({ data: { targa: "GM111AA", modelo: "Furgon", area: "DHL", hubId: 501, kmGmnl: true, kmActual: 1000, kmUltimoMantenimiento: 500 } });
    const enlazadoSinKm = await prisma.vehiculo.create({ data: { targa: "GM333CC", modelo: "Furgon", area: "DHL", hubId: 502, kmActual: 1000, kmUltimoMantenimiento: 500 } });
    ids.enlazadoSinKm = enlazadoSinKm.id;
    const propio = await prisma.vehiculo.create({ data: { targa: "GM222BB", modelo: "Furgon", area: "DHL", kmActual: 1000, kmUltimoMantenimiento: 500 } });
    Object.assign(ids, { enlazado: enlazado.id, propio: propio.id });
    const hoy = Date.now();
    const servicio = (codigo, driverId, dias) =>
      prisma.record.create({
        data: {
          driverId, vehicleId: enlazado.id, clientId: cliente.id, descripcion: "Prueba", codigo, destinazione: "Parma", fechaServicio: new Date(hoy - dias * 86400000),
          eta: new Date(hoy - dias * 86400000 + 3600000), fechaRetiro: new Date(hoy - dias * 86400000), spedizzione: "EXTRA_PIAZZA", estado: "CONSEGNATO", kilometros: 100,
        },
      });
    await servicio("G1", ana.id, 3); await servicio("G2", ana.id, 4); await servicio("G3", luis.id, 5);
    await servicio("G-VIEJO", luis.id, 200); await servicio("G-VIEJO2", luis.id, 201); await servicio("G-VIEJO3", luis.id, 202); // fuera de la ventana de 90 dias
    server = createServer(app);
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server?.close(r));
    await prisma?.$disconnect();
  });

  test("la ficha trae el chofer habitual estimado (solo los ultimos 90 dias) y la lista no", async () => {
    const { status, body } = await api("GET", `/vehiculos/${ids.enlazado}`);
    assert.equal(status, 200);
    assert.equal(body.data.vehicle.choferHabitual.nombre, "Ana Test");
    assert.equal(body.data.vehicle.choferHabitual.dias, 2);
    const lista = await api("GET", "/vehiculos");
    assert.equal((lista.body.data.vehicles ?? lista.body.data).find((v) => v.id === ids.enlazado).choferHabitual, undefined);
  });

  test("los km y los datos de un vehiculo que venia enlazado con GMNL se cambian aqui", async () => {
    const mantenimiento = await api("POST", `/vehiculos/${ids.enlazado}/mantenimiento`, { kmUltimoMantenimiento: 1200, kmActual: 1500 });
    assert.equal(mantenimiento.status, 200);
    const patch = await api("PATCH", `/vehiculos/${ids.enlazado}`, { estado: "EN_MANTENIMIENTO", marca: "Fiat" });
    assert.equal(patch.status, 200, JSON.stringify(patch.body));
    const v = await prisma.vehiculo.findUnique({ where: { id: ids.enlazado } });
    assert.deepEqual([v.kmActual, v.estado, v.marca], [1500, "EN_MANTENIMIENTO", "Fiat"]);
  });

  test("un vehiculo nuevo queda sin enlazar", async () => {
    const r = await api("POST", "/vehiculos", { targa: "GM444DD", modelo: "Furgon nuevo", area: "DHL", combustible: "DIESEL" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const v = await prisma.vehiculo.findUnique({ where: { targa: "GM444DD" } });
    assert.equal(v.hubId, null);
  });
});
