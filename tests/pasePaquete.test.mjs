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
const { ensureCircuit } = await import("../src/services/rutaEstimada.service.js");
const { nextContinuationCode } = await import("../src/services/traspaso.service.js");
const { crearPase, recibirPase } = await import("../src/services/pasePaquete.service.js");
const { closeServiceForActor } = await import("../src/services/horas.service.js");

// Sin red: los lugares salen de la cache de direcciones y las rutas se estiman en linea recta.
globalThis.fetch = async () => {
  throw new Error("sin red");
};
const LUGARES = { "agrate brianza": [45.575, 9.351], "bergamo via roma": [45.695, 9.67], "monza": [45.584, 9.274] };
prisma.geocodeCache.findUnique = async ({ where }) => {
  const [lat, lng] = LUGARES[where.queryKey] ?? [45.5, 9.2];
  return { lat, lng };
};

// Base de datos en memoria con lo justo.
const records = new Map();
const pases = new Map();
const usuarios = new Map([
  ["a", { id: "a", nombre: "Ana", apellido: "Uno", cargo: "CHOFER", estado: "ACTIVO", grupo: "MILANO" }],
  ["b", { id: "b", nombre: "Beto", apellido: "Dos", cargo: "CHOFER", estado: "ACTIVO", grupo: "MILANO" }],
]);
const completo = (r) =>
  r && {
    ...r,
    continuaciones: [...records.values()].filter((x) => x.servicioOrigenId === r.id),
    servicioOrigen: r.servicioOrigenId ? records.get(r.servicioOrigenId) : null,
    files: [],
  };
const cumple = (r, where) =>
  Object.entries(where).every(([k, v]) => {
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) return v.in.includes(r[k]);
      if ("not" in v) return r[k] !== v.not;
      return true;
    }
    return r[k] === v;
  });
prisma.record.findUnique = prisma.record.findFirst = async ({ where }) => completo([...records.values()].find((r) => cumple(r, where))) ?? null;
prisma.record.findMany = async ({ where }) =>
  [...records.values()].filter((r) => cumple(r, where)).sort((x, y) => (x.compactadoOrden ?? 0) - (y.compactadoOrden ?? 0)).map(completo);
prisma.record.update = async ({ where, data }) => {
  const r = records.get(where.id);
  if (!r) return null;
  for (const [k, v] of Object.entries(data)) r[k] = v?.constructor?.name === "DbNull" ? null : v;
  return completo(r);
};
prisma.record.create = async ({ data }) => {
  const { stops, ...campos } = data;
  const r = { id: `n${records.size}`, createdAt: new Date(), stops: stops.create, ...campos, vehicle: { targa: "AB123CD", modelo: "Ducato" } };
  records.set(r.id, r);
  return completo(r);
};
prisma.$transaction = async (arg) => (typeof arg === "function" ? arg(prisma) : Promise.all(arg));
prisma.user.findUnique = async ({ where }) => usuarios.get(where.id) ?? null;
prisma.user.findMany = async () => [];
prisma.pasePaquete.findUnique = async ({ where }) => pases.get(where.id) ?? null;
prisma.pasePaquete.findFirst = async ({ where }) => [...pases.values()].find((p) => p.codigo === where.codigo && !p.confirmadoAt && !p.canceladoAt) ?? null;
prisma.pasePaquete.create = async ({ data }) => {
  const p = { id: `p${pases.size}`, confirmadoAt: null, canceladoAt: null, createdAt: new Date(), ...data };
  pases.set(p.id, p);
  return p;
};
prisma.pasePaquete.updateMany = async ({ where, data }) => {
  const found = [...pases.values()].filter((p) => cumple(p, where));
  found.forEach((p) => Object.assign(p, data));
  return { count: found.length };
};
prisma.declaracionVehiculo.findFirst = async () => null;
prisma.recordVehiculoHistorial.create = async () => ({});
prisma.pushToken.findMany = async () => [];
prisma.solicitudServicio.findFirst = async () => null;
prisma.velocidadPagoChofer.findMany = async () => [];
// El que recibio ya subio la foto de la bolla de entrega.
prisma.recordFile.count = async () => 1;

const hoy = new Date();
const servicio = (id, driverId, parada, extra = {}) => ({
  id,
  codigo: id.toUpperCase(),
  driverId,
  vehicleId: "v1",
  vehicle: { targa: "AB123CD" },
  estado: "IN_CONSEGNA",
  aceptacionChofer: "CONFIRMADA",
  retiroConfirmadoAt: hoy,
  fechaServicio: hoy,
  createdAt: hoy,
  eta: hoy,
  destinazione: parada,
  spedizzione: "EXTRA",
  salidaDireccion: "Monza",
  salidaLat: 45.584,
  salidaLng: 9.274,
  compactadoId: null,
  horasEstado: null,
  servicioOrigenId: null,
  traspasoDesde: null,
  traspasoHora: null,
  stops: [{ orden: 0, direccion: parada, lat: 45.695, lng: 9.67 }],
  ...extra,
});
const km = (tramos) => Math.round(tramos.reduce((s, t) => s + t.km, 0) * 10) / 10;
const hasta = (tramos) => tramos.map((t) => t.hasta);
const A = { id: "a", cargo: "CHOFER" };
const B = { id: "b", cargo: "CHOFER" };

test("en una cadena de pases el codigo se numera sobre el original", async () => {
  records.clear();
  records.set("x", { id: "x", codigo: "S1" });
  records.set("y", { id: "y", codigo: "S1-R" });
  assert.equal(await nextContinuationCode("S1-R"), "S1-R2");
  assert.equal(await nextContinuationCode("S1"), "S1-R2");
});

test("no se puede pasar lo que no es tuyo, sin retiro o ya pasado", async () => {
  records.clear();
  records.set("s1", servicio("s1", "a", "Bergamo Via Roma"));
  await assert.rejects(crearPase(B, { recordId: "s1", lugar: "Agrate Brianza" }), /no lo tiene/);
  records.get("s1").retiroConfirmadoAt = null;
  await assert.rejects(crearPase(A, { recordId: "s1", lugar: "Agrate Brianza" }), /confirmar el retiro/);
});

test("pase desde su punto de salida: A va al lugar del pase y B desde ahi entrega", async () => {
  records.clear();
  pases.clear();
  records.set("s1", servicio("s1", "a", "Bergamo Via Roma"));
  const pase = await crearPase(A, { recordId: "s1", lugar: "Agrate Brianza" });
  assert.match(pase.codigo, /^\d{6}$/);
  await assert.rejects(recibirPase(A, { codigo: pase.codigo, desde: "SALIDA" }), /lo estás pasando tú/);

  const nuevo = await recibirPase(B, { codigo: pase.codigo, desde: "SALIDA" });
  const r = records.get(nuevo.recordId);
  assert.equal(nuevo.codigo, "S1-R");
  assert.equal(r.driverId, "b");
  assert.equal(r.estado, "IN_CONSEGNA");
  assert.equal(r.aceptacionChofer, "CONFIRMADA");
  assert.equal(r.traspasoDesde, "SALIDA");
  assert.equal(r.traspasoLugar, "Agrate Brianza");
  // El dia del tramo de B es el dia en que recibio el paquete.
  assert.equal(r.fechaServicio.getTime(), r.traspasoHora.getTime());
  await assert.rejects(recibirPase(B, { codigo: pase.codigo, desde: "SALIDA" }), /no vale/);

  const deA = await ensureCircuit("s1", { force: true });
  assert.deepEqual(hasta(deA.tramos).slice(0, -1), ["Monza", "Agrate Brianza"]);
  assert.equal(deA.tramos.length, 3);
  const deB = await ensureCircuit(r.id, { force: true });
  assert.deepEqual(hasta(deB.tramos).slice(0, -1), ["Agrate Brianza", "Bergamo Via Roma"]);
  assert.equal(deB.tramos.length, 3);
});

test("quien recibe desde otro lugar sale de ahi y vuelve a su punto de salida", async () => {
  records.clear();
  pases.clear();
  records.set("s1", servicio("s1", "a", "Bergamo Via Roma"));
  const pase = await crearPase(A, { recordId: "s1", lugar: "Agrate Brianza" });
  const nuevo = await recibirPase(B, { codigo: pase.codigo, desde: "OTRO", desdeTexto: "Monza" });
  const deB = await ensureCircuit(nuevo.recordId, { force: true });
  assert.equal(deB.tramos[0].desde, "Monza");
  assert.equal(deB.tramos.at(-1).hasta, "Punto de salida");
});

test("viniendo de otra entrega, las dos van en un viaje y cada una se lleva su parte", async () => {
  records.clear();
  pases.clear();
  records.set("s1", servicio("s1", "a", "Bergamo Via Roma"));
  // La entrega anterior de B ya esta hecha.
  records.set("s0", servicio("s0", "b", "Monza", { estado: "CONSEGNATO", salidaDireccion: null, salidaLat: null, salidaLng: null, stops: [{ orden: 0, direccion: "Monza", lat: 45.584, lng: 9.274 }] }));
  const pase = await crearPase(A, { recordId: "s1", lugar: "Agrate Brianza" });
  await assert.rejects(recibirPase(B, { codigo: pase.codigo, desde: "ENTREGA", desdeRecordId: "s1" }), /ya no se puede juntar/);
  const nuevo = await recibirPase(B, { codigo: pase.codigo, desde: "ENTREGA", desdeRecordId: "s0" });
  const previa = records.get("s0");
  const recibido = records.get(nuevo.recordId);
  assert.ok(previa.compactadoId);
  assert.equal(recibido.compactadoId, previa.compactadoId);
  assert.deepEqual([previa.compactadoOrden, recibido.compactadoOrden], [1, 2]);

  const viaje = await ensureCircuit("s0", { force: true });
  assert.ok(viaje.tramos.some((t) => t.desde === "Monza" && t.hasta === "Agrate Brianza"));
  const { S0: parteAnterior, "S1-R": parteRecibida } = viaje.partes;
  assert.equal(parteRecibida.tramos[0].hasta, "Agrate Brianza");
  assert.equal(Math.round((parteAnterior.km + parteRecibida.km) * 10) / 10, viaje.km);
  assert.equal(parteAnterior.km, km(viaje.tramos.slice(0, viaje.tramos.length - parteRecibida.tramos.length)));
});

test("con la entrega anterior ya cerrada, desde el paquete recibido se termina el viaje", async () => {
  records.clear();
  pases.clear();
  records.set("s1", servicio("s1", "a", "Bergamo Via Roma"));
  records.set("s0", servicio("s0", "b", "Monza", { estado: "CONSEGNATO", stops: [{ orden: 0, direccion: "Monza", lat: 45.584, lng: 9.274 }] }));
  prisma.record.updateMany = async ({ where, data }) => {
    const found = [...records.values()].filter((r) => cumple(r, where));
    found.forEach((r) => Object.assign(r, data));
    return { count: found.length };
  };
  const pase = await crearPase(A, { recordId: "s1", lugar: "Agrate Brianza" });
  const nuevo = await recibirPase(B, { codigo: pase.codigo, desde: "ENTREGA", desdeRecordId: "s0" });
  await closeServiceForActor(B, nuevo.recordId, { esperaMin: 0 });
  assert.equal(records.get(nuevo.recordId).estado, "CONSEGNATO");
});

test("quien recibio puede volver a pasarlo (cadena sin limite)", async () => {
  records.clear();
  pases.clear();
  records.set("s1", servicio("s1", "a", "Bergamo Via Roma"));
  const uno = await crearPase(A, { recordId: "s1", lugar: "Agrate Brianza" });
  const deB = await recibirPase(B, { codigo: uno.codigo, desde: "SALIDA" });
  const dos = await crearPase(B, { recordId: deB.recordId, lugar: "Monza" });
  const deC = await recibirPase(A, { codigo: dos.codigo, desde: "SALIDA" });
  assert.equal(deC.codigo, "S1-R2");
  // El del medio: del lugar donde lo recibio al lugar donde lo paso, sin llegar a la entrega.
  const medio = await ensureCircuit(deB.recordId, { force: true });
  assert.deepEqual(hasta(medio.tramos).slice(0, -1), ["Agrate Brianza", "Monza"]);
});

const { aVistaCliente, comoServicioOriginal } = await import("../src/services/relevoCliente.service.js");

test("el cliente ve un solo servicio, en consegna hasta que entrega el ultimo", async () => {
  records.clear();
  pases.clear();
  records.set("s1", servicio("s1", "a", "Bergamo Via Roma"));
  const uno = await crearPase(A, { recordId: "s1", lugar: "Agrate Brianza" });
  const deB = await recibirPase(B, { codigo: uno.codigo, desde: "SALIDA" });
  const dos = await crearPase(B, { recordId: deB.recordId, lugar: "Monza" });
  const deC = await recibirPase(A, { codigo: dos.codigo, desde: "SALIDA" });
  // Quienes lo pasaron ya terminaron su parte.
  records.get("s1").estado = "CONSEGNATO";
  records.get(deB.recordId).estado = "CONSEGNATO";

  const buscar = prisma.record.findMany;
  prisma.record.findMany = async ({ where }) => {
    const todos = [...records.values()];
    if (where.servicioOrigenId) return todos.filter((r) => where.servicioOrigenId.in.includes(r.servicioOrigenId) && r.traspasoDesde);
    return todos.filter((r) => r.traspasoDesde && where.OR.some((o) => (o.id ? o.id.in.includes(r.id) : o.servicioOrigenId.in.includes(r.servicioOrigenId))));
  };
  try {
    const original = () => completo(records.get("s1"));
    const [enCamino] = await aVistaCliente([original()], {});
    assert.equal(enCamino.estado, "IN_CONSEGNA");
    records.get(deC.recordId).estado = "CONSEGNATO";
    assert.equal((await aVistaCliente([original()], {}))[0].estado, "CONSEGNATO");

    // Seguimiento y avisos: solo el ultimo tramo, con el id y el codigo del original.
    const filas = ["s1", deB.recordId, deC.recordId].map((id) => ({ id, codigo: records.get(id).codigo }));
    assert.deepEqual(await comoServicioOriginal(filas), [{ id: "s1", codigo: "S1" }]);
  } finally {
    prisma.record.findMany = buscar;
  }
});

test("un servicio terminado hace poco se puede pasar; uno viejo no", async () => {
  records.clear();
  pases.clear();
  const reabiertos = [];
  prisma.avisoCliente.deleteMany = async ({ where }) => reabiertos.push(where.recordId);
  records.set("t1", { ...servicio("t1", "a", "Bergamo Via Roma"), estado: "CONSEGNATO", horasEstado: "PENDIENTE", fechaServicio: new Date() });
  const pase = await crearPase(A, { recordId: "t1", lugar: "Agrate Brianza" });
  const deB = await recibirPase(B, { codigo: pase.codigo, desde: "SALIDA" });
  assert.equal(records.get(deB.recordId).estado, "IN_CONSEGNA");
  // Lo de A queda como estaba y al cliente se le volvera a avisar la entrega.
  assert.equal(records.get("t1").estado, "CONSEGNATO");
  assert.deepEqual(reabiertos, ["t1"]);

  records.set("t2", { ...servicio("t2", "a", "Monza"), estado: "CONSEGNATO", fechaServicio: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000) });
  await assert.rejects(() => crearPase(A, { recordId: "t2", lugar: "Agrate Brianza" }), { statusCode: 409 });
});
