// Que vehiculos ven cada usuario cliente y cada app conectada: solo los de su lista (Acceso clientes). Sin base: se simula prisma.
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
const { sinVehiculoOculto, targaParaCliente, targasVisiblesDe } = await import("../src/utils/visibilidadCliente.js");
const { getCambiosCliente, listServiciosCliente, toClienteServicio } = await import("../src/services/cliente.service.js");
const { aServizioVivo } = await import("../src/services/collegamentoVivo.service.js");
const { aRegistroCondiviso } = await import("../src/services/collegamentoRegistri.service.js");
const { datiAggiornamento } = await import("../src/services/collegamentoInvio.service.js");
const { vehiculosClienteSchema } = await import("../src/validators/vehiculosCliente.validator.js");
const { processClienteAvisos } = await import("../src/services/clienteAvisos.service.js");

const conPrisma = async (mocks, fn) => {
  const antes = mocks.map(([modelo, metodo]) => [modelo, metodo, prisma[modelo][metodo]]);
  for (const [modelo, metodo, impl] of mocks) prisma[modelo][metodo] = impl;
  try {
    return await fn();
  } finally {
    for (const [modelo, metodo, original] of antes) prisma[modelo][metodo] = original;
  }
};
// Ids de vehiculo -> targa. Cada cliente y cada app tienen su lista de ids.
const TARGAS = { v1: "GA 111 AA", v2: "ZZ999ZZ" };
const flota = () => ["vehiculo", "findMany", async ({ where }) => where.id.in.filter((id) => TARGAS[id]).map((id) => ({ id, targa: TARGAS[id] }))];
const oculto = { targa: "ZZ999ZZ" };
const visible = { targa: "GA111AA" };
const gps = { fuente: "VEHICULO", lat: 45.46, lng: 9.19, actualizada: "2026-12-20T08:55:00.000Z" };
const seguimiento = (vehiculo) => ({ id: "s1", codigo: "C1", estado: "IN_CONSEGNA", destino: "Via Roma 1", etaPlan: "2026-12-20T09:00:00Z", vehiculo, gps, sinGps: true, chofer: { nombre: "Marta" } });

test("lo que no esta en la lista no se ve: ni targa ni posicion", async () => {
  await conPrisma([flota()], async () => {
    const visibles = await targasVisiblesDe(["v1"]);
    assert.equal(targaParaCliente(oculto, visibles), null);
    assert.equal(targaParaCliente(visible, visibles), "GA111AA");
    assert.equal(targaParaCliente({ targa: "SIN-ASIGNAR" }, new Set(["SIN-ASIGNAR"])), null);
    assert.equal((await targasVisiblesDe([])).size, 0);
    assert.equal((await targasVisiblesDe(undefined)).size, 0);
    const portal = (v) => toClienteServicio(sinVehiculoOculto(seguimiento(v), visibles), { conMapa: true });
    assert.equal(portal("ZZ999ZZ").targa, null);
    assert.equal(portal("ZZ999ZZ").posicion, null);
    assert.equal(portal("ZZ999ZZ").sinSenal, false);
    assert.equal(portal("ga111aa").targa, "ga111aa");
    assert.ok(portal("GA111AA").posicion);
    const vivo = aServizioVivo(sinVehiculoOculto(seguimiento("ZZ999ZZ"), visibles), { destino: "Via Roma 1" });
    assert.equal(vivo.codigo, "C1");
    assert.ok(!("targa" in vivo) && !("gps" in vivo));
  });
});

test("app conectada: ni en los registros ni en los avisos sale la targa de un vehiculo que no esta en su lista", () => {
  const fila = { id: "r1", codigo: "c", estado: "CONSEGNATO", fechaServicio: new Date(), eta: new Date(), updatedAt: new Date(), destinazione: "d", spedizzione: "DHL", vehicle: oculto };
  const visibles = new Set(["GA111AA"]);
  assert.equal(aRegistroCondiviso(fila, { visibles }).targa, undefined);
  assert.equal(aRegistroCondiviso({ ...fila, vehicle: visible }, { visibles }).targa, "GA111AA");
  assert.equal(aRegistroCondiviso({ ...fila, vehicle: visible }).targa, undefined);
  assert.equal(datiAggiornamento({ estado: "RITIRATO", vehicle: oculto }, visibles).targa, null);
  assert.equal(datiAggiornamento({ estado: "RITIRATO", vehicle: visible }, visibles).targa, "GA111AA");
});

test("portal: cada usuario ve sus vehiculos; los cambios de targa solo nombran los suyos", async () => {
  const user = (clienteVehiculos) => ({ id: "u1", clienteId: "cl1", clienteAreas: [], clienteModulos: ["HISTORIAL"], clienteVehiculos });
  const servicio = (id, vehicle) => ({ id, codigo: id, estado: "CONSEGNATO", fechaServicio: new Date("2026-12-10T08:00:00Z"), eta: new Date(), destinazione: "d", vehicle, driver: null, client: null, stops: [], files: [] });
  const cambio = (id, campo, anterior, nuevo) => ({ id, campo, anterior, nuevo, editorNombre: "Ufficio", createdAt: new Date() });
  await conPrisma(
    [
      flota(),
      ["record", "findMany", async () => [servicio("a", visible), servicio("b", oculto)]],
      ["record", "findFirst", async () => ({ id: "a", solicitud: null })],
      ["cambioServicio", "findMany", async () => [cambio("1", "targa", "ZZ999ZZ", "GA111AA"), cambio("2", "targa", null, "ZZ999ZZ"), cambio("3", "ciudad", "Lodi", "Pero")]],
    ],
    async () => {
      const targas = async (lista) => (await listServiciosCliente(user(lista), { month: "2026-12" })).servicios.map((s) => s.targa);
      assert.deepEqual(await targas(["v1"]), ["GA111AA", null]);
      assert.deepEqual(await targas(["v2"]), [null, "ZZ999ZZ"]);
      assert.deepEqual(await targas([]), [null, null]);
      const { cambios } = await getCambiosCliente(user(["v1"]), "a");
      assert.deepEqual(cambios.map((c) => [c.id, c.anterior, c.nuevo]), [["1", null, "GA111AA"], ["3", "Lodi", "Pero"]]);
    }
  );
});

test("avisos al celular: la matricula solo va a quien tiene ese vehiculo", async () => {
  const enviados = [];
  const users = [
    { id: "si", clienteId: "cl1", clienteAreas: [], clienteVehiculos: ["v1"] },
    { id: "no", clienteId: "cl1", clienteAreas: [], clienteVehiculos: [] },
  ];
  await conPrisma(
    [
      flota(),
      ["user", "findMany", async () => users],
      ["record", "findMany", async () => []],
      ["avisoCliente", "findMany", async () => []],
      ["avisoCliente", "upsert", async () => ({})],
      ["avisoCliente", "deleteMany", async () => ({})],
    ],
    async () => {
      const servicio = { id: "s1", codigo: "C1", clienteId: "cl1", tipo: "dhl-milano", vehiculo: "GA111AA", llego: false, retrasoMin: 0, llegadaEstimada: null };
      await processClienteAvisos([servicio], Date.now(), { enviar: async (ids, aviso) => enviados.push([ids.join(","), aviso.body]) });
    }
  );
  assert.deepEqual(enviados.sort(), [["no", "C1 è in viaggio."], ["si", "C1 (GA111AA) è in viaggio."]]);
});

test("las listas se guardan como ids de vehiculo", () => {
  assert.equal(vehiculosClienteSchema.safeParse({ vehiculos: ["3f2b0c1e-8f0a-4a4e-9d3c-2b1a5c6d7e8f"] }).success, true);
  assert.equal(vehiculosClienteSchema.safeParse({ vehiculos: [] }).success, true);
  assert.equal(vehiculosClienteSchema.safeParse({ vehiculos: ["x"] }).success, false);
});
