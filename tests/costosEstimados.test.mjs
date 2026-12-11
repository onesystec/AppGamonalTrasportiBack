// "Costos operativos" del Resumen: el pago a choferes llega separado (km, espera, reperibilidad), el combustible es una
// estimacion (km x consumo medio de la categoria x precio del litro de benzina o diesel) y el Area C pagada cuenta como gasto.
// Pruebas con base LOCAL (GAMONAL_TEST_DATABASE_URL a localhost): la API de verdad, con el token de cada rol.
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

describe("Costos estimados del Resumen (base local)", { skip: !dbOk && "falta GAMONAL_TEST_DATABASE_URL (localhost)" }, () => {
  let server, base, prisma, estimar;
  const tokens = {};
  const ids = {};

  const api = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, text };
  };
  const mkUser = (cargo, correo) =>
    prisma.user.create({ data: { nombre: cargo, apellido: "Test", area: "DHL", cargo, fechaNacimiento: new Date("1985-01-01"), numeroCelular: "3331234567", correoElectronico: correo, password: "x" } });

  before(async () => {
    const { default: app } = await import("../src/app.js");
    ({ prisma } = await import("../src/config/prisma.js"));
    ({ estimarCombustible: estimar } = await import("../src/services/costosEstimados.service.js"));
    const { signToken } = await import("../src/utils/jwt.js");
    await prisma.$executeRawUnsafe('TRUNCATE "area_c_entries","records","clients","vehiculos","users","configuracion" RESTART IDENTITY CASCADE');
    const owner = await mkUser("OWNER", "owner-costos@t.it");
    const chofer = await mkUser("CHOFER", "chofer-costos@t.it");
    Object.assign(ids, { owner: owner.id, chofer: chofer.id });
    for (const [k, v] of Object.entries(ids)) tokens[k] = signToken({ sub: v });

    const cliente = await prisma.client.create({ data: { nombre: "Cliente costos" } });
    const conCategoria = await prisma.vehiculo.create({ data: { targa: "CC111AA", modelo: "Furgon", area: "DHL", categoria: "H1_L1", combustible: "BENZINA" } });
    const diesel = await prisma.vehiculo.create({ data: { targa: "CC333DD", modelo: "Furgon", area: "DHL", categoria: "H1_L1", combustible: "DIESEL" } });
    const sinCombustible = await prisma.vehiculo.create({ data: { targa: "CC444EE", modelo: "Furgon", area: "DHL", categoria: "H1_L1" } });
    const sinCategoria = await prisma.vehiculo.create({ data: { targa: "CC222BB", modelo: "Furgon", area: "DHL", combustible: "BENZINA" } });
    const servicio = (codigo, vehicleId, extra = {}) =>
      prisma.record.create({
        data: {
          driverId: chofer.id, vehicleId, clientId: cliente.id, descripcion: "Prueba", codigo, destinazione: "Milano",
          fechaServicio: new Date("2026-11-10T10:00:00Z"), eta: new Date("2026-11-10T11:00:00Z"), spedizzione: "EXTRA_PIAZZA",
          estado: "CONSEGNATO", kilometros: 100, ...extra,
        },
      });
    ids.rConCategoria = (await servicio("CO-1", conCategoria.id, { tiempoEspera: 1.5, horasEstado: "APROBADAS" })).id;
    ids.rSinCategoria = (await servicio("CO-2", sinCategoria.id)).id;
    ids.rDiesel = (await servicio("CO-3", diesel.id)).id;
    ids.rSinCombustible = (await servicio("CO-4", sinCombustible.id)).id;

    const entrada = (extra) => prisma.areaCEntry.create({ data: { vehicleId: conCategoria.id, targa: "CC111AA", ...extra } });
    await entrada({ enteredAt: new Date("2026-11-05T09:00:00Z"), pagado: true, paidAt: new Date("2026-11-05T12:00:00Z") });
    await entrada({ enteredAt: new Date("2026-11-06T09:00:00Z"), pagado: false });
    await entrada({ enteredAt: new Date("2026-11-07T09:00:00Z"), pagado: false, descartada: true });
    await entrada({ enteredAt: new Date("2026-10-20T09:00:00Z"), pagado: true, paidAt: new Date("2026-10-20T12:00:00Z") });

    server = createServer(app);
    await new Promise((r) => server.listen(0, r));
    base = `http://localhost:${server.address().port}`;
  });
  after(async () => {
    server?.close();
    await prisma?.$disconnect();
  });

  test("estimar combustible: km x punto medio del consumo de la categoria x precio del litro", () => {
    const costos = { precioBenzinaEur: 2, precioDieselEur: 3 };
    const benzina = estimar({ km: 100, categoria: "H1_L1", combustible: "BENZINA", costos });
    assert.equal(benzina.litros, 8.25);
    assert.equal(benzina.costo, 16.5);
    assert.equal(estimar({ km: 100, categoria: "H1_L1", combustible: "DIESEL", costos }).costo, 24.75, "el diesel usa su precio");
    assert.equal(estimar({ km: 100, categoria: null, combustible: "BENZINA", costos }), null, "sin categoria no se estima");
    assert.equal(estimar({ km: 100, categoria: "H1_L1", combustible: null, costos }), null, "sin combustible cargado no se estima");
    assert.equal(estimar({ km: 0, categoria: "H1_L1", combustible: "BENZINA", costos }), null, "sin km no se estima");
  });

  test("los costos estimados arrancan con sus valores iniciales y solo la oficina los lee", async () => {
    const r = await api("GET", "/finanzas/costos-estimados", { token: tokens.owner });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.data.costos, { areaCEur: 7.5, precioBenzinaEur: 1.89, precioDieselEur: 2.17 });
    assert.equal((await api("GET", "/finanzas/costos-estimados", { token: tokens.chofer })).status, 403);
    assert.equal((await api("PUT", "/finanzas/costos-estimados", { token: tokens.chofer, body: { areaCEur: 1 } })).status, 403);
  });

  test("pago por servicio: km, espera y reperibilidad separados, que suman el total", async () => {
    const r = await api("GET", "/finanzas/pago-servicios?desde=2026-11&hasta=2026-11", { token: tokens.owner });
    assert.equal(r.status, 200, r.text);
    const item = r.body.data.pagoServicios.items.find((i) => i.id === ids.rConCategoria);
    assert.ok(item, "el servicio esta en el pago");
    assert.ok(item.base > 0, "paga los km");
    assert.ok(item.espera > 0, "la espera aprobada se paga");
    assert.ok(Math.abs(item.total - (item.base + item.espera + item.reperibilidad)) < 0.02, `total ${item.total} = base + espera + reperibilidad`);
  });

  test("cada servicio trae con que se calculo su pago y su combustible, y la respuesta trae la tarifa del mes", async () => {
    const r = await api("GET", "/finanzas/pago-servicios?desde=2026-11&hasta=2026-11", { token: tokens.owner });
    const { items, tarifas } = r.body.data.pagoServicios;
    const item = items.find((i) => i.id === ids.rConCategoria);
    assert.equal(item.km, 100);
    assert.ok(["DIA", "NOCHE"].includes(item.franja));
    assert.equal(item.kmCombustible, 100);
    assert.equal(item.consumoL100, 8.25);
    assert.equal(item.combustibleTipo, "BENZINA");
    // Desde Octubre 2026 el pago es el calculo por categoria (la tarifa lo informa): el servicio lleva la parte que le toca del pago de su chofer.
    assert.equal(tarifas["2026-11"].pagoPorCategoria, true);
    assert.equal(tarifas["2026-11"].categoria.conduccionEur, 10);
    assert.equal(item.pagoPorCategoria, true);
    assert.ok(item.base > 0 && Math.abs(item.total - (item.base + item.espera + item.reperibilidad)) < 0.02);
    assert.equal(item.esperaHoras > 0 ? Math.round((item.espera / item.esperaHoras) * 100) / 100 : 0, tarifas["2026-11"].esperaHoraEur);
    const sinCat = items.find((i) => i.id === ids.rSinCategoria);
    assert.equal(sinCat.consumoL100, null);
    const sinComb = items.find((i) => i.id === ids.rSinCombustible);
    assert.equal(sinComb.combustibleTipo, null);
    assert.ok(sinComb.consumoL100 > 0);
  });

  test("combustible aproximado por servicio con el precio de su combustible; sin categoria o sin combustible no se estima", async () => {
    const r = await api("GET", "/finanzas/pago-servicios?desde=2026-11&hasta=2026-11", { token: tokens.owner });
    const items = r.body.data.pagoServicios.items;
    const por = (id) => items.find((i) => i.id === id);
    assert.equal(por(ids.rConCategoria).litros, 8.25);
    assert.equal(por(ids.rConCategoria).combustible, 15.59); // benzina: 8,25 L x 1,89
    assert.equal(por(ids.rDiesel).combustible, 17.9); // diesel: 8,25 L x 2,17
    for (const id of [ids.rSinCategoria, ids.rSinCombustible]) {
      assert.equal(por(id).combustible, null);
      assert.equal(por(id).litros, null);
    }
  });

  test("Area C: las entradas del rango con su estado de pago; las eliminadas y las de otro mes no entran", async () => {
    const r = await api("GET", "/finanzas/pago-servicios?desde=2026-11&hasta=2026-11", { token: tokens.owner });
    const { areaC } = r.body.data.pagoServicios;
    assert.equal(areaC.length, 2);
    assert.deepEqual(areaC.map((e) => e.pagado), [true, false]);
    assert.ok(areaC.every((e) => e.areaKey === "dhl-milano" && e.targa === "CC111AA"));
    const dosMeses = await api("GET", "/finanzas/pago-servicios?desde=2026-10&hasta=2026-11", { token: tokens.owner });
    assert.equal(dosMeses.body.data.pagoServicios.areaC.length, 3);
  });

  test("el Admin cambia el importe del Area C y el precio de cada combustible, y el combustible lo refleja", async () => {
    const malo = await api("PUT", "/finanzas/costos-estimados", { token: tokens.owner, body: { precioDieselEur: -1 } });
    assert.equal(malo.status, 400);
    const ok = await api("PUT", "/finanzas/costos-estimados", { token: tokens.owner, body: { areaCEur: 9, precioBenzinaEur: 2, precioDieselEur: 3 } });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.body.data.costos, { areaCEur: 9, precioBenzinaEur: 2, precioDieselEur: 3 });
    const r = await api("GET", "/finanzas/pago-servicios?desde=2026-11&hasta=2026-11", { token: tokens.owner });
    const items = r.body.data.pagoServicios.items;
    assert.equal(items.find((i) => i.id === ids.rConCategoria).combustible, 16.5);
    assert.equal(items.find((i) => i.id === ids.rDiesel).combustible, 24.75);
    assert.equal(r.body.data.pagoServicios.costos.areaCEur, 9);
  });

  test("al crear un vehiculo hay que elegir benzina o diesel; al editar se puede cambiar", async () => {
    const datos = { targa: "ZZ999ZZ", modelo: "Nuevo", area: "DHL" };
    const sin = await api("POST", "/vehiculos", { token: tokens.owner, body: datos });
    assert.equal(sin.status, 400, sin.text);
    assert.ok(JSON.stringify(sin.body).includes("benzina o diesel"), sin.text);
    const malo = await api("POST", "/vehiculos", { token: tokens.owner, body: { ...datos, combustible: "GAS" } });
    assert.equal(malo.status, 400, malo.text);
    const ok = await api("POST", "/vehiculos", { token: tokens.owner, body: { ...datos, combustible: "DIESEL" } });
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.body.data.vehicle?.combustible ?? ok.body.data.combustible, "DIESEL");
    const id = ok.body.data.vehicle?.id ?? ok.body.data.id;
    const cambio = await api("PATCH", `/vehiculos/${id}`, { token: tokens.owner, body: { combustible: "BENZINA" } });
    assert.equal(cambio.status, 200, cambio.text);
    const lista = await api("GET", "/vehiculos", { token: tokens.owner });
    const v = (lista.body.data.vehicles ?? lista.body.data).find((x) => x.id === id);
    assert.equal(v.combustible, "BENZINA");
  });
});
