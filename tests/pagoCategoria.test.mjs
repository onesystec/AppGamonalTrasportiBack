// Pago por categoria (desde Octubre 2026): Pago a choferes, el pago por servicio del dashboard y el Resumen de Finanzas dan lo mismo.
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
});

const round = (v) => Math.round(v * 100) / 100;
const suma = (xs) => round(xs.reduce((a, b) => a + b, 0));

describe("Pago por categoria (base local)", { skip: !dbOk && "falta GAMONAL_TEST_DATABASE_URL (localhost)" }, () => {
  let server, base, prisma, token, ana, luis;
  const api = async (method, path, body) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  before(async () => {
    const { default: app } = await import("../src/app.js");
    ({ prisma } = await import("../src/config/prisma.js"));
    const { signToken } = await import("../src/utils/jwt.js");
    await prisma.$executeRawUnsafe('TRUNCATE "categoria_pago_choferes","records","clients","vehiculos","users","configuracion" RESTART IDENTITY CASCADE');
    const mk = (cargo, nombre, correo) =>
      prisma.user.create({ data: { nombre, apellido: "Test", area: "DHL", cargo, fechaNacimiento: new Date("1985-01-01"), numeroCelular: "3331234567", correoElectronico: correo, password: "x" } });
    const owner = await mk("OWNER", "Owner", "owner-cat@t.it");
    ana = await mk("CHOFER", "Ana", "ana-cat@t.it");
    luis = await mk("CHOFER", "Luis", "luis-cat@t.it");
    token = signToken({ sub: owner.id });
    const cliente = await prisma.client.create({ data: { nombre: "Cliente cat" } });
    const wizz = await prisma.client.create({ data: { nombre: "WIZZ Fiumicino" } });
    const vehiculo = await prisma.vehiculo.create({ data: { targa: "CT111AA", modelo: "Furgon", area: "DHL" } });
    const servicio = (codigo, driverId, fecha, km, clientId = cliente.id) =>
      prisma.record.create({
        data: {
          driverId, vehicleId: vehiculo.id, clientId, descripcion: "Prueba", codigo, destinazione: "Parma", fechaServicio: new Date(fecha),
          eta: new Date(new Date(fecha).getTime() + 3600000), fechaRetiro: new Date(fecha), spedizzione: "EXTRA_PIAZZA", estado: "CONSEGNATO", kilometros: km,
        },
      });
    // Octubre 2026 (por categoria): Ana 3 servicios (uno de fin de semana: reperibilita) y una navette WIZZ; Luis 1 servicio.
    await servicio("A1", ana.id, "2026-10-06T08:00:00Z", 300);
    await servicio("A2", ana.id, "2026-10-07T08:00:00Z", 450);
    await servicio("A3", ana.id, "2026-10-10T08:00:00Z", 120); // sabado
    await servicio("AW", ana.id, "2026-10-12T08:00:00Z", 80, wizz.id);
    await servicio("L1", luis.id, "2026-10-08T08:00:00Z", 500);
    // Septiembre 2026 (calculo antiguo, por servicio).
    await servicio("S1", ana.id, "2026-09-08T08:00:00Z", 300);
    server = createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    await prisma?.$disconnect();
  });

  test("Octubre: el total de cada chofer es su calculo por categoria y cada servicio suma lo suyo", async () => {
    const r = await api("GET", "/finanzas/pagos?month=2026-10");
    assert.equal(r.status, 200);
    const pagos = r.body.data.pagos;
    const a = pagos.porChofer.find((c) => c.nombre.startsWith("Ana"));
    assert.equal(a.pagoPorCategoria, true);
    assert.equal(a.categoriaPago.categoria, "JUNIOR");
    assert.equal(a.total, a.categoriaPago.resultado);
    // 300 + 450 + 120 km de servicios normales; la navette WIZZ (80 km) se paga a 200 fijos y no entra en la conduccion.
    const kmConduccion = a.km - 80;
    const esperado = round((kmConduccion / a.categoriaPago.factor) * 10) + a.salidasReperibilidad * 10 + 200 + a.asistencia?.noTrabajados * 0;
    assert.ok(a.total >= esperado - 100.01 && a.total <= esperado + 200.01, `total ${a.total} vs ~${esperado}`);
    assert.notEqual(a.total, a.totalAntiguo, "el pago por categoria no coincide con el antiguo");

    // Los servicios del chofer suman exactamente su total, y el total general es la suma de choferes.
    const det = await api("GET", `/finanzas/pagos?month=2026-10&driverId=${a.driverId}`);
    const servicios = det.body.data.pagos.servicios;
    assert.equal(servicios.length, 4);
    assert.equal(suma(servicios.map((s) => s.total)), a.total);
    for (const s of servicios) assert.equal(round(s.pagoBase + s.pagoEspera + s.pagoReperibilidad), s.total);
    const wizzServicio = servicios.find((s) => s.codigo === "AW");
    assert.ok(wizzServicio.pagoBase >= 200, "la navette lleva su tarifa fija");
    assert.equal(pagos.total.total, suma(pagos.porChofer.map((c) => c.total)));
  });

  test("el pago por servicio del dashboard y el Resumen de Finanzas suman lo mismo que Pago a choferes", async () => {
    const pagos = (await api("GET", "/finanzas/pagos?month=2026-10")).body.data.pagos;
    const dash = (await api("GET", "/finanzas/pago-servicios?desde=2026-09&hasta=2026-10")).body.data.pagoServicios;
    const items = dash.items;
    const ids = new Set((await prisma.record.findMany({ where: { fechaServicio: { gte: new Date("2026-10-01"), lt: new Date("2026-11-01") } }, select: { id: true } })).map((x) => x.id));
    assert.equal(suma(items.filter((i) => ids.has(i.id)).map((i) => i.total)), pagos.total.total, "dashboard = Pago a choferes en Octubre");
    assert.equal(dash.tarifas["2026-10"].pagoPorCategoria, true);
    assert.equal(dash.tarifas["2026-09"].pagoPorCategoria, false);
    assert.equal(items.find((i) => ids.has(i.id)).pagoPorCategoria, true);

    const resumen = (await api("GET", "/finanzas/resumen?month=2026-10")).body.data.resumen;
    const serie = (resumen.serie ?? []).find((m) => m.label === "Oct");
    assert.ok(serie, "la serie de 6 meses trae Octubre");
    assert.equal(serie.pagoChoferes, pagos.total.total, "Resumen = Pago a choferes en Octubre");
  });

  test("Septiembre sigue con el calculo antiguo, sin cambios", async () => {
    const r = await api("GET", "/finanzas/pagos?month=2026-09");
    const a = r.body.data.pagos.porChofer.find((c) => c.nombre.startsWith("Ana"));
    assert.equal(a.pagoPorCategoria, false);
    assert.equal(a.categoriaPago, null);
    assert.equal(a.total, a.totalAntiguo);
    assert.ok(a.total > 0);
  });

  test("lo que la oficina ajusta en el calculo por categoria cambia lo que se paga (total, servicios, dashboard)", async () => {
    const antes = (await api("GET", "/finanzas/pagos?month=2026-10")).body.data.pagos.porChofer.find((c) => c.nombre.startsWith("Luis"));
    const put = await api("PUT", "/finanzas/categoria-pago", { driverId: luis.id, month: "2026-10", ajuste: 37.5 });
    assert.equal(put.status, 200);
    const despues = (await api("GET", "/finanzas/pagos?month=2026-10")).body.data.pagos.porChofer.find((c) => c.nombre.startsWith("Luis"));
    assert.equal(round(despues.total - antes.total), 37.5);
    const det = (await api("GET", `/finanzas/pagos?month=2026-10&driverId=${luis.id}`)).body.data.pagos.servicios;
    assert.equal(suma(det.map((s) => s.total)), despues.total);
    // El Resumen (que se guarda unos segundos en memoria) y el dashboard ya reflejan el ajuste.
    const resumen = (await api("GET", "/finanzas/resumen?month=2026-10")).body.data.resumen;
    const total = (await api("GET", "/finanzas/pagos?month=2026-10")).body.data.pagos.total.total;
    assert.equal(resumen.serie.find((m) => m.label === "Oct").pagoChoferes, total);
    const dash = (await api("GET", "/finanzas/pago-servicios?desde=2026-10&hasta=2026-10")).body.data.pagoServicios;
    assert.equal(suma(dash.items.map((i) => i.total)), total);
  });
});
