// Que vehiculos ven las empresas cliente y las apps conectadas: solo los marcados en Vehiculos. Sin base: se simula prisma.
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
const { sinVehiculoOculto, targaParaCliente, targasVisiblesCliente } = await import("../src/utils/visibilidadCliente.js");
const { getCambiosCliente, listServiciosCliente, toClienteServicio } = await import("../src/services/cliente.service.js");
const { aServizioVivo } = await import("../src/services/collegamentoVivo.service.js");
const { aRegistroCondiviso } = await import("../src/services/collegamentoRegistri.service.js");
const { datiAggiornamento } = await import("../src/services/collegamentoInvio.service.js");
const { clienteVisibilidadSchema } = await import("../src/validators/vehicle.validator.js");

const conPrisma = async (mocks, fn) => {
  const antes = mocks.map(([modelo, metodo]) => [modelo, metodo, prisma[modelo][metodo]]);
  for (const [modelo, metodo, impl] of mocks) prisma[modelo][metodo] = impl;
  try {
    return await fn();
  } finally {
    for (const [modelo, metodo, original] of antes) prisma[modelo][metodo] = original;
  }
};
const flota = (...targas) => ["vehiculo", "findMany", async ({ where }) => (assert.deepEqual(where, { visibleCliente: true }), targas.map((targa) => ({ targa })))];
const oculto = { targa: "ZZ999ZZ", visibleCliente: false };
const visible = { targa: "GA111AA", visibleCliente: true };
const gps = { fuente: "VEHICULO", lat: 45.46, lng: 9.19, actualizada: "2026-12-20T08:55:00.000Z" };
const seguimiento = (vehiculo) => ({ id: "s1", codigo: "C1", estado: "IN_CONSEGNA", destino: "Via Roma 1", etaPlan: "2026-12-20T09:00:00Z", vehiculo, gps, sinGps: true, chofer: { nombre: "Marta" } });

test("sin marcar no se ve: ni targa ni posicion", async () => {
  assert.equal(targaParaCliente(oculto), null);
  assert.equal(targaParaCliente({ targa: "GA111AA" }), null);
  assert.equal(targaParaCliente(visible), "GA111AA");
  assert.equal(targaParaCliente({ targa: "SIN-ASIGNAR", visibleCliente: true }), null);
  await conPrisma([flota("GA 111 AA")], async () => {
    const visibles = await targasVisiblesCliente();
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

test("app conectada: ni en los registros ni en los avisos sale la targa de un vehiculo oculto", () => {
  const fila = { id: "r1", codigo: "c", estado: "CONSEGNATO", fechaServicio: new Date(), eta: new Date(), updatedAt: new Date(), destinazione: "d", spedizzione: "DHL", vehicle: oculto };
  assert.equal(aRegistroCondiviso(fila).targa, undefined);
  assert.equal(aRegistroCondiviso({ ...fila, vehicle: visible }).targa, "GA111AA");
  assert.equal(datiAggiornamento({ estado: "RITIRATO", vehicle: oculto }).targa, null);
});

test("portal: historial sin la targa oculta y cambios de targa solo entre vehiculos visibles", async () => {
  const user = { id: "u1", clienteId: "cl1", clienteAreas: [], clienteModulos: ["HISTORIAL"] };
  const servicio = (id, vehicle) => ({ id, codigo: id, estado: "CONSEGNATO", fechaServicio: new Date("2026-12-10T08:00:00Z"), eta: new Date(), destinazione: "d", vehicle, driver: null, client: null, stops: [], files: [] });
  const cambio = (id, campo, anterior, nuevo) => ({ id, campo, anterior, nuevo, editorNombre: "Ufficio", createdAt: new Date() });
  await conPrisma(
    [
      flota("GA111AA"),
      ["record", "findMany", async () => [servicio("a", visible), servicio("b", oculto)]],
      ["record", "findFirst", async () => ({ id: "a", solicitud: null })],
      ["cambioServicio", "findMany", async () => [cambio("1", "targa", "ZZ999ZZ", "GA111AA"), cambio("2", "targa", null, "ZZ999ZZ"), cambio("3", "ciudad", "Lodi", "Pero")]],
    ],
    async () => {
      const { servicios } = await listServiciosCliente(user, { month: "2026-12" });
      assert.deepEqual(servicios.map((s) => s.targa), ["GA111AA", null]);
      const { cambios } = await getCambiosCliente(user, "a");
      assert.deepEqual(cambios.map((c) => [c.id, c.anterior, c.nuevo]), [["1", null, "GA111AA"], ["3", "Lodi", "Pero"]]);
    }
  );
});

test("la oficina marca vehiculos por lista de ids", () => {
  assert.equal(clienteVisibilidadSchema.safeParse({ ids: ["3f2b0c1e-8f0a-4a4e-9d3c-2b1a5c6d7e8f"], visibleCliente: true }).success, true);
  assert.equal(clienteVisibilidadSchema.safeParse({ ids: [], visibleCliente: true }).success, false);
  assert.equal(clienteVisibilidadSchema.safeParse({ ids: ["x"], visibleCliente: "si" }).success, false);
});
