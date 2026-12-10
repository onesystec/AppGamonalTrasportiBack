// Respaldo de los peajes: cuando el chofer no sube los mancatos de un sentido (ida / vuelta) del servicio ni declara "sin peaje", el costo se
// estima con los peajes por los que paso y un tarifario aprendido de los mancatos; lo declarado siempre manda.
// Las pruebas puras no necesitan base; las de API usan la base LOCAL (GAMONAL_TEST_DATABASE_URL a localhost).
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

// Los modulos del servidor leen el entorno al cargarse: se importan despues de fijarlo.
const { effectiveTolls, tollCoverage } = await import("../src/utils/tollCost.js");
const { construirTarifario, haversineKm, precioPago, promedioRobusto } = await import("../src/utils/peajeTarifa.js");
const { partirIdaVuelta } = await import("../src/services/peajesEstimados.service.js");
const { agruparPagos, pagoCompacto } = await import("../src/services/peajes.service.js");

// Dos casetas de una misma autopista a ~ 90 km una de otra (Milano - Parma, aprox.).
const milano = [45.4, 9.2];
const parma = [44.8, 10.3];
const pagoMP = { k: "E:milano|parma", tp: "E", d: "Milano Sud", h: "Parma", op: "autostrade", a: milano, b: parma };
const pagoLiscate = { k: "U:liscate", tp: "B", d: "Liscate", h: null, op: "tem", a: [45.47, 9.4], b: null };

describe("Peajes: reglas puras", () => {
  test("el estimado solo completa: los declarados mandan y no se suman entre si", () => {
    assert.deepEqual(effectiveTolls({ manual: null, mancatosTotal: 0, mancatosCount: 0, estimado: 12.345 }), { fuente: "ESTIMADO", total: 12.35, estimado: 12.35 });
    assert.deepEqual(effectiveTolls({ manual: 99, mancatosTotal: 10, mancatosCount: 1, estimado: 4 }), { fuente: "MANCATOS", total: 14, estimado: 4 });
    assert.deepEqual(effectiveTolls({ manual: 20, mancatosTotal: 0, mancatosCount: 0, estimado: 0 }), { fuente: "MANUAL", total: 20, estimado: 0 });
    assert.deepEqual(effectiveTolls({ manual: null, mancatosTotal: 0, mancatosCount: 0 }), { fuente: null, total: 0, estimado: 0 });
  });

  test("un sentido esta cubierto por un mancato de ese tramo o por la declaracion de sin peaje; el valor a mano cubre todo", () => {
    const sola = tollCoverage({ counts: { mancatoIda: 1, mancatoVuelta: 0, mancatoSinTramo: 0 }, declared: {}, manual: null });
    assert.deepEqual([sola.ida, sola.vuelta, sola.motivoIda], [true, false, "MANCATO"]);
    const sinPeaje = tollCoverage({ counts: {}, declared: { sinPeajeVuelta: true }, manual: null });
    assert.deepEqual([sinPeaje.ida, sinPeaje.vuelta, sinPeaje.motivoVuelta], [false, true, "SIN_PEAJE"]);
    // Un mancato sin tramo cubre el primer sentido que falte.
    const sinTramo = tollCoverage({ mancatos: [{ tramo: null }], declared: {}, manual: null });
    assert.deepEqual([sinTramo.ida, sinTramo.vuelta], [true, false]);
    const manual = tollCoverage({ counts: {}, declared: {}, manual: 15 });
    assert.deepEqual([manual.ida, manual.vuelta, manual.motivoIda], [true, true, "MANUAL"]);
  });

  test("el tarifario aprende el promedio de cada tramo, sin contar avisos disparatados", () => {
    assert.equal(promedioRobusto([9, 10, 11, 190]), 10);
    const obs = [8, 10, 12].map((c) => ({ pagos: [pagoMP], costos: [c] }));
    const t = construirTarifario(obs);
    assert.equal(t.pares["E:milano|parma"].n, 3);
    assert.equal(t.pares["E:milano|parma"].prom, 10);
    assert.deepEqual(precioPago(pagoMP, t), { eur: 10, base: "TRAMO", n: 3 });
  });

  test("un tramo que todavia no se vio se estima con la tarifa oficial de su concesionaria y una barrera unica por el promedio de las barreras", () => {
    const obs = [
      ...[8, 10, 12].map((c) => ({ pagos: [pagoMP], costos: [c] })),
      ...[2, 3, 4].map((c) => ({ pagos: [pagoLiscate], costos: [c] })),
    ];
    const t = construirTarifario(obs);
    const otroTramo = { k: "E:otro", tp: "E", d: "Milano Sud", h: "Piacenza", op: "autostrade", a: milano, b: [45.05, 9.7] };
    const estimado = precioPago(otroTramo, t);
    // Autostrade per l'Italia, clase A: km en linea recta x 1,2 x 0,07869 EUR/km.
    assert.equal(estimado.base, "OFICIAL");
    assert.equal(estimado.eur, Math.round(haversineKm(milano, [45.05, 9.7]) * 1.2 * 0.07869 * 100) / 100);
    const otraBarrera = precioPago({ k: "U:otra", tp: "B", d: "Otra", h: null, op: "tem", a: [45.5, 9.5], b: null }, t);
    assert.deepEqual([otraBarrera.base, otraBarrera.eur], ["UNICO", 3]);
    // Sin ningun dato de barreras se supone un valor fijo y se dice; el tramo con concesionaria conocida sigue usando la tarifa oficial.
    assert.equal(precioPago(otraBarrera.base && { k: "U:x", tp: "B", d: "X", h: null, op: null, a: [45, 9], b: null }, construirTarifario([])).base, "DEFECTO");
    assert.equal(precioPago(otroTramo, construirTarifario([])).base, "OFICIAL");
  });

  test("un mancato disparatado no ensena el tarifario: una barrera de 190 EUR se descarta y el promedio general pide al menos 3 datos", () => {
    const portico = (k, op = null) => ({ k, tp: "F", d: "Portico free-flow", h: null, op, a: [45.5, 9.1], b: null });
    // El caso real de noviembre: un mancato de 190 EUR en una barrera (Terrazzano) llego a valer 190 EUR para cualquier portico.
    const solo190 = construirTarifario([{ pagos: [portico("U:terrazzano", "Milano Serravalle - Milano Tangenziali")], costos: [190] }]);
    assert.equal(solo190.descartadas, 1);
    assert.equal(solo190.usadas, 0);
    assert.equal(solo190.unico.global, null);
    assert.equal(Object.keys(solo190.pares).length, 0);
    // Un tramo entrada -> salida de ~4 km tampoco puede costar 190 EUR; uno largo con su tarifa normal si se aprende.
    const corto = { k: "E:corto", tp: "E", d: "A", h: "B", op: "autostrade", a: [45.4, 9.2], b: [45.43, 9.23] };
    assert.equal(construirTarifario([{ pagos: [corto], costos: [190] }]).descartadas, 1);
    assert.equal(construirTarifario([{ pagos: [pagoMP], costos: [9.5] }]).descartadas, 0);
    // Con 1 o 2 datos buenos tampoco se usa el promedio general; con 3 si.
    const dos = construirTarifario([3, 4].map((c, i) => ({ pagos: [portico(`U:${i}`)], costos: [c] })));
    assert.equal(dos.unico.global, null);
    const tres = construirTarifario([3, 4, 5].map((c, i) => ({ pagos: [portico(`U:${i}`)], costos: [c] })));
    assert.deepEqual([tres.unico.global.n, tres.unico.global.v], [3, 4]);
    // Un aviso por pago del grupo (varios pagos y varios mancatos) tambien se filtra.
    const grupo = construirTarifario([{ pagos: [pagoMP, pagoLiscate], costos: [100, 120] }]);
    assert.equal(grupo.descartadas, 1);
  });

  test("una caseta suelta o un portico de una concesionaria conocida vale ~30 km de su tarifa; sin concesionaria, el valor por defecto; lo aprendido manda", () => {
    const suelta = (op, k = "U:s") => ({ k, tp: "B", d: "Caseta", h: null, op, a: [45.5, 9.5], b: null });
    const aspi = precioPago(suelta("Autostrade per l'Italia"), null);
    assert.deepEqual([aspi.base, aspi.eur, aspi.km], ["TIPICO", Math.round(30 * 0.07869 * 100) / 100 < 1 ? 1 : Math.round(30 * 0.07869 * 100) / 100, 30]);
    const brebemi = precioPago(suelta("BreBeMi"), null);
    assert.deepEqual([brebemi.base, brebemi.eur], ["TIPICO", Math.round(30 * 0.22837 * 100) / 100]);
    assert.ok(precioPago(suelta("BreBeMi"), null, "B").eur > brebemi.eur);
    assert.equal(precioPago(suelta(null), null).base, "DEFECTO");
    assert.equal(precioPago(suelta(null), null).eur, 6);
    // Una barrera con precio propio aprendido (3 avisos o mas) manda sobre el tipico.
    const t = construirTarifario([2, 3, 4].map((c, i) => ({ pagos: [suelta("Autostrade per l'Italia", `U:${i}`)], costos: [c] })));
    assert.deepEqual([precioPago(suelta("Autostrade per l'Italia", "U:otra"), t).base, precioPago(suelta("Autostrade per l'Italia", "U:otra"), t).eur], ["UNICO", 3]);
  });

  test("cada autopista tiene su precio por km: Brebemi cuesta mas que Serravalle, y la clase B mas que la A", () => {
    const a = [45.4655, 9.4254];
    const b = [45.5453, 10.1146];
    const pago = (op, d = "A", h = "B") => ({ k: `E:${op}`, tp: "E", d, h, op, a, b });
    const brebemi = precioPago(pago("BreBeMi"), null).eur;
    const serravalle = precioPago(pago("Milano Serravalle - Milano Tangenziali", "Pavia Nord", "Casei Gerola"), null).eur;
    const aspi = precioPago(pago("Autostrade per l'Italia"), null).eur;
    assert.ok(brebemi > aspi * 2.5 && aspi > serravalle * 0.9, `${brebemi} / ${aspi} / ${serravalle}`);
    assert.ok(precioPago(pago("BreBeMi"), null, "B").eur > brebemi);
    // Concesionaria desconocida y sin avisos que la respalden: se usa la referencia nacional.
    const ref = precioPago(pago(null), null);
    assert.deepEqual([ref.base, ref.eur], ["REFERENCIA", aspi]);
    // Lo declarado de ese mismo tramo manda sobre la tarifa oficial.
    const t = construirTarifario([8, 9].map((c) => ({ pagos: [pago("BreBeMi")], costos: [c] })));
    assert.deepEqual(precioPago(pago("BreBeMi"), t), { eur: 8.5, base: "TRAMO", n: 2 });
  });

  test("las autopistas aproximadas se estiman por km y los sistemas abiertos por tarifa fija", () => {
    const a = [45.5, 9.4];
    const b = [45.0, 10.2];
    const pago = (op, h = "B") => ({ k: `E:${op}`, tp: "E", d: "A", h, op, a, b });
    const teem = precioPago(pago("TEEM"), null);
    assert.deepEqual([teem.base, teem.verificado], ["OFICIAL", false]);
    assert.ok(teem.eur > precioPago(pago("Autostrade per l'Italia"), null).eur * 2);
    assert.deepEqual([precioPago(pago("Tangenziale di Napoli"), null).eur, precioPago(pago("Tangenziale di Napoli"), null).base], [1, "FIJO"]);
    assert.equal(precioPago(pago("Salerno Pompei Napoli"), null, "B").eur, 2.25);
    // Un pago de barrera unica de un sistema abierto tambien usa la tarifa fija.
    assert.equal(precioPago({ k: "U:x", tp: "B", d: "Napoli Barra", h: null, op: "Salerno Pompei Napoli", a, b: null }, null).eur, 2.25);
  });

  test("las concesionarias con tabla oficial leida quedan cerca del peaje real de un tramo completo", () => {
    const cerca = (op, a, b, real) => {
      const r = precioPago({ k: `E:${op}`, tp: "E", d: "A", h: "B", op, a, b }, null);
      assert.equal(r.base, "OFICIAL");
      assert.ok(Math.abs(r.eur - real) / real < 0.15, `${op}: ${r.eur} vs ${real}`);
      return r;
    };
    assert.equal(cerca("Autostrada Brescia Verona Vicenza Padova", [45.55, 10.28], [45.4, 11.95], 10.2).verificado, true);
    assert.equal(cerca("Autovia Padana", [45.02, 9.67], [45.51, 10.19], 6.9).verificado, true);
    assert.equal(cerca("SATAP", [45.04, 7.65], [45.47, 9.0], 17.5).verificado, true);
    // Concessioni del Tirreno: la A10 (Liguria) tiene tarifa propia; la A12 de Toscana usa la referencia nacional.
    cerca("Concessioni del Tirreno", [44.3, 8.5], [43.8, 7.6], 14.8);
    assert.equal(precioPago({ k: "E:x", tp: "E", d: "Viareggio", h: "Pisa", op: "Concessioni del Tirreno", a: [43.89, 10.26], b: [43.7, 10.4] }, null).base, "REFERENCIA");
  });

  test("las casetas de concesionarias distintas se emparejan (ticket cerrado) salvo las de peaje fijo, y el pago se valua con el promedio de ambas tarifas", () => {
    const caseta = (id, operador, lat, lng) => ({ id, nombre: id, operador, tipo: "CASELLO", lat, lng });
    const [cruce, napoli] = agruparPagos([
      caseta("Modena Nord", "Autostrade per l'Italia", 44.7, 10.9),
      caseta("Trento", "Autostrada del Brennero", 46.1, 11.1),
      caseta("Napoli Barra", "Salerno Pompei Napoli", 40.9, 14.3),
    ]);
    assert.deepEqual([cruce.tipo, cruce.operador, cruce.operador2], ["ENTRADA_SALIDA", "Autostrade per l'Italia", "Autostrada del Brennero"]);
    assert.equal(napoli.tipo, "BARRERA_UNICA");
    const mixto = precioPago(pagoCompacto(cruce), null);
    const solo = (op) => precioPago({ ...pagoCompacto(cruce), op, op2: undefined }, null).eur;
    assert.ok(mixto.eur > solo("Autostrada del Brennero") && mixto.eur < solo("Autostrade per l'Italia"), `${mixto.eur}`);
    // Un sistema abierto no se empareja con una caseta de otra concesionaria.
    const [uno, dos] = agruparPagos([caseta("Napoli Barra", "Salerno Pompei Napoli", 40.9, 14.3), caseta("Angri", "Autostrade per l'Italia", 40.7, 14.5)]);
    assert.deepEqual([uno.tipo, dos.tipo], ["BARRERA_UNICA", "BARRERA_UNICA"]);
  });

  test("varios pagos con varios mancatos dan un promedio general, pero no se atribuyen a un tramo", () => {
    const grupo = (costos) => ({ pagos: [pagoMP, pagoLiscate], costos });
    const t = construirTarifario([[10, 4], [8, 4], [9, 5]].map(grupo));
    assert.deepEqual(Object.keys(t.pares), []);
    assert.equal(t.porPago.n, 3);
    assert.equal(Math.round(t.porPago.v * 100) / 100, 6.67);
    assert.equal(precioPago(pagoLiscate, t).eur, 6.67);
    // Con menos de 3 avisos el promedio todavia no es confiable.
    assert.equal(construirTarifario([grupo([10, 4])]).porPago, null);
  });

  test("los peajes cruzados por el GPS se parten en ida y vuelta en la ultima parada", () => {
    const linea = [[9.2, 45.4], [9.5, 45.2], [10.3, 44.8], [9.6, 45.1], [9.2, 45.4]];
    const peajes = [{ id: "a", orden: 1 }, { id: "b", orden: 2 }, { id: "c", orden: 3 }];
    const { ida, vuelta } = partirIdaVuelta(peajes, linea, { lat: 44.8, lng: 10.3 });
    assert.deepEqual([ida.map((p) => p.id), vuelta.map((p) => p.id)], [["a", "b"], ["c"]]);
    assert.deepEqual(partirIdaVuelta(peajes, linea, null).vuelta, []);
  });
});

describe("Peajes estimados en la API (base local)", { skip: !dbOk && "falta GAMONAL_TEST_DATABASE_URL (localhost)" }, () => {
  let server, base, prisma;
  const tokens = {};
  const ids = {};

  const api = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const servicio = async (codigo) => {
    const { body } = await api("GET", "/records/2026/11", { token: tokens.owner });
    return body.data.records.find((r) => r.codigo === codigo);
  };
  const mancato = (numero, recordId, tramo, costo) =>
    prisma.mancatoPagamento.create({
      data: {
        numero, targa: "PE111AA", vehicleId: ids.vehiculo, driverId: ids.chofer, recordId, tramo, costo, asignacion: "CONFIRMADO",
        fecha: new Date("2026-11-10"), fechaHoraTransito: new Date("2026-11-10T09:00:00Z"), fechaVencimiento: new Date("2026-11-25"),
      },
    });

  before(async () => {
    const { default: app } = await import("../src/app.js");
    ({ prisma } = await import("../src/config/prisma.js"));
    const { signToken } = await import("../src/utils/jwt.js");
    await prisma.$executeRawUnsafe('TRUNCATE "mancato_pagamentos","records","clients","vehiculos","users","configuracion" RESTART IDENTITY CASCADE');
    const mkUser = (cargo, correo) =>
      prisma.user.create({ data: { nombre: cargo, apellido: "Test", area: "DHL", cargo, fechaNacimiento: new Date("1985-01-01"), numeroCelular: "3331234567", correoElectronico: correo, password: "x" } });
    const owner = await mkUser("OWNER", "owner-peajes@t.it");
    const chofer = await mkUser("CHOFER", "chofer-peajes@t.it");
    Object.assign(ids, { owner: owner.id, chofer: chofer.id });
    for (const [k, v] of Object.entries({ owner: owner.id, chofer: chofer.id })) tokens[k] = signToken({ sub: v });
    const cliente = await prisma.client.create({ data: { nombre: "Cliente peajes" } });
    const vehiculo = await prisma.vehiculo.create({ data: { targa: "PE111AA", modelo: "Furgon", area: "DHL", categoria: "H1_L1", combustible: "DIESEL" } });
    ids.vehiculo = vehiculo.id;
    const crear = (codigo, extra = {}) =>
      prisma.record.create({
        data: {
          driverId: chofer.id, vehicleId: vehiculo.id, clientId: cliente.id, descripcion: "Prueba", codigo, destinazione: "Parma",
          fechaServicio: new Date("2026-11-10T08:00:00Z"), eta: new Date("2026-11-10T11:00:00Z"), spedizzione: "EXTRA_PIAZZA",
          estado: "CONSEGNATO", kilometros: 100, ...extra,
        },
      });
    const ruta = { fuente: "GPS", ida: [pagoMP], vuelta: [pagoLiscate], at: new Date().toISOString() };
    // Servicios con un solo pago por sentido y un solo mancato: de ahi aprende el tarifario (8, 10 y 12 por Milano-Parma, y el 11 de PE-IDA; 3 por Liscate).
    for (const [i, costo] of [8, 10, 12].entries()) {
      const r = await crear(`PE-L${i}`, { peajesRuta: { ...ruta, vuelta: [] }, fechaServicio: new Date("2026-10-05T08:00:00Z") });
      await mancato(`L-${i}`, r.id, "IDA", costo);
    }
    for (const [i, costo] of [2, 3, 4].entries()) {
      const r = await crear(`PE-B${i}`, { peajesRuta: { ...ruta, ida: [], vuelta: [pagoLiscate] }, fechaServicio: new Date("2026-10-06T08:00:00Z") });
      await mancato(`B-${i}`, r.id, "VUELTA", costo);
    }
    ids.sin = (await crear("PE-SIN", { peajesRuta: ruta })).id;
    ids.conIda = (await crear("PE-IDA", { peajesRuta: ruta })).id;
    ids.sinVuelta = (await crear("PE-SINPEAJE", { peajesRuta: ruta, sinPeajeVuelta: true })).id;
    ids.manual = (await crear("PE-MANUAL", { peajesRuta: ruta, peajes: 7 })).id;
    ids.sinRuta = (await crear("PE-SINRUTA")).id;
    ids.anterior = (await crear("PE-OLD", { peajesRuta: ruta, fechaServicio: new Date("2026-09-10T08:00:00Z") })).id;
    await mancato("I-1", ids.conIda, "IDA", 11);
    server = createServer(app);
    await new Promise((r) => server.listen(0, r));
    base = `http://localhost:${server.address().port}`;
  });
  after(async () => {
    server?.close();
    await prisma?.$disconnect();
  });

  test("sin comprobantes ni declaracion, los dos sentidos se estiman con el tarifario aprendido", async () => {
    const r = await servicio("PE-SIN");
    assert.equal(r.peajesDetalle.fuente, "ESTIMADO");
    assert.equal(r.peajes, 13.25);
    assert.equal(r.peajesDetalle.estimado.fuente, "GPS");
    assert.deepEqual(r.peajesDetalle.estimado.tramos.map((t) => [t.tramo, t.eur, t.pagos[0].base]), [["IDA", 10.25, "TRAMO"], ["VUELTA", 3, "TRAMO"]]);
  });

  test("cuando el chofer sube el mancato de un sentido, solo ese deja de estimarse", async () => {
    const r = await servicio("PE-IDA");
    assert.equal(r.peajesDetalle.fuente, "MANCATOS");
    assert.equal(r.peajes, 14); // 11 del mancato de la ida + 3 estimados de la vuelta
    assert.equal(r.peajesDetalle.estimado.total, 3);
    assert.equal(r.peajesDetalle.estimado.tramos[0].cubierto, "MANCATO");
  });

  test("declarar sin peaje en un sentido lo anula; un valor a mano cubre todo; sin ruta o antes de la fecha de corte no se estima", async () => {
    const sin = await servicio("PE-SINPEAJE");
    assert.equal(sin.peajes, 10.25);
    assert.equal(sin.peajesDetalle.estimado.tramos[1].cubierto, "SIN_PEAJE");
    const manual = await servicio("PE-MANUAL");
    assert.equal(manual.peajes, 7);
    assert.equal(manual.peajesDetalle.fuente, "MANUAL");
    assert.equal(manual.peajesDetalle.estimado, null);
    const sinRuta = await servicio("PE-SINRUTA");
    assert.equal(sinRuta.peajes, 0);
    assert.equal(sinRuta.peajesDetalle.estimado, null);
    const { body } = await api("GET", "/records/2026/9", { token: tokens.owner });
    const anterior = body.data.records.find((x) => x.codigo === "PE-OLD");
    assert.equal(anterior.peajes, 0);
  });

  test("el dashboard (vista resumen) trae los peajes con el estimado, igual que el listado completo, sin exponer la ruta guardada", async () => {
    // Era el motivo de que Costos operativos mostrara solo los mancatos: la vista resumen no estimaba.
    const { status, body } = await api("GET", "/records?vista=resumen", { token: tokens.owner });
    assert.equal(status, 200);
    const por = Object.fromEntries(body.data.records.map((r) => [r.codigo, r]));
    assert.equal(por["PE-SIN"].peajes, 13.25);
    assert.equal(por["PE-SIN"].peajesDetalle.fuente, "ESTIMADO");
    assert.equal(por["PE-SIN"].peajesDetalle.estimado.total, 13.25);
    assert.equal(por["PE-IDA"].peajes, 14);
    assert.equal(por["PE-MANUAL"].peajes, 7);
    assert.equal(por["PE-SINRUTA"].peajes, 0);
    assert.ok(!("peajesRuta" in por["PE-SIN"]));
    // El mismo importe que el listado completo del mes.
    assert.equal(por["PE-SIN"].peajes, (await servicio("PE-SIN")).peajes);
  });

  test("el recalculo de peajes encuentra los servicios terminados desde la fecha de corte y dice cuales ya tienen ruta o GPS", async () => {
    // Era un 500 en produccion: "vehicleId: { not: null }" no es valido en un campo obligatorio y el boton nunca llego a funcionar.
    const { findServiciosParaPeajes } = await import("../src/models/peajesRuta.model.js");
    const filas = await findServiciosParaPeajes({ desde: new Date("2026-10-01T00:00:00Z") });
    const por = Object.fromEntries(filas.map((f) => [f.codigo, f]));
    assert.equal(por["PE-OLD"], undefined);
    assert.deepEqual([por["PE-SINRUTA"].tieneRuta, por["PE-SINRUTA"].fuenteRuta], [false, null]);
    assert.deepEqual([por["PE-SIN"].tieneRuta, por["PE-SIN"].fuenteRuta], [true, "GPS"]);
    assert.ok(!("peajesRuta" in por["PE-SIN"]));
  });

  test("el tarifario aprendido se puede consultar", async () => {
    const { status, body } = await api("GET", "/finanzas/peajes-tarifario?refrescar=1", { token: tokens.owner });
    assert.equal(status, 200);
    const mp = body.data.tramos.find((t) => t.tramo === "Milano Sud → Parma");
    assert.deepEqual([mp.n, mp.prom, mp.min, mp.max], [4, 10.25, 8, 12]);
    assert.equal(body.data.recalculo.enCurso, false);
    assert.equal((await api("GET", "/finanzas/peajes-tarifario", { token: tokens.chofer })).status, 403);
  });
});
