// Al confirmar el retiro se manda a la app conectada la llegada estimada: GPS del vehiculo y, si no reporta, el celular del chofer.
// Sin base de datos: tablas y servicios externos (GPS, rutas, la otra app) simulados.
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: "postgresql://x:y@localhost:5432/none", JWT_SECRET: "0123456789abcdef0123456789abcdef",
  RESET_PASSWORD_URL: "http://localhost:5173/reset", RESEND_API_KEY: "x", RESEND_FROM_EMAIL: "x@x.io", R2_ACCOUNT_ID: "x", R2_ACCESS_KEY_ID: "x",
  R2_SECRET_ACCESS_KEY: "x", R2_BUCKET_NAME: "x", GOOGLE_MAPS_API_KEY: "x", COLLEGAMENTI_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
  OSRM_BASE_URL: "http://osrm.test", ONESYSTEC_BASE_URL: "http://gps.test", ONESYSTEC_API_KEY: "clave-de-prueba", VELOCITY_FLEET_REFRESH_TOKEN: "",
  ESTIMATE_TRAFFIC_FACTOR: "1.15", ESTIMATE_STOP_MIN: "10", GPS_RESPALDO_ENABLED: "true", PHONE_LOCATION_ENABLED: "false",
});

const { prisma } = await import("../src/config/prisma.js");
const { encryptSecret } = await import("../src/utils/secretBox.js");
const { estimarLlegada } = await import("../src/services/seguimiento.service.js");
const { avisarLlegadaEstimada } = await import("../src/services/collegamentoInvio.service.js");
const { posicionDeRetiro } = await import("../src/services/record.service.js");

const AHORA = Date.now();
let gpsVehiculo; // posiciones de OneSystec
let origenes; // desde donde se pidio cada ruta
let tramos; // tramos que devuelve el calculo de rutas
let avisos; // cuerpos enviados a la otra app
let solicitud;

const json = (data) => ({ ok: true, status: 200, json: async () => data });
globalThis.fetch = async (url, opciones) => {
  const u = String(url);
  if (u.startsWith("http://gps.test/vehicles/")) return json(gpsVehiculo);
  if (u.startsWith("http://gps.test/vehicles")) return json([{ id: "os1", plate: "AA111AA" }]);
  if (u.startsWith("http://osrm.test")) {
    origenes.push(new URL(u).pathname.split("/").at(-1).split(";")[0]);
    return json({ code: "Ok", routes: [{ distance: 50000, duration: 3600, geometry: { type: "LineString", coordinates: [] }, legs: tramos }] });
  }
  if (u.startsWith("https://piazza.example")) {
    avisos.push(JSON.parse(opciones.body));
    return json({ data: { ok: true } });
  }
  throw new Error("llamada no esperada");
};

const servicio = {
  id: "r1", codigo: "S1", estado: "RITIRATO", eta: new Date(AHORA + 7200000), fechaRetiro: new Date(AHORA), fechaServicio: new Date(AHORA),
  compactadoId: null, driverId: "d1", vehicle: { id: "v1", targa: "AA111AA" }, stops: [{ orden: 1, direccion: "Via Roma 1", lat: 45.6, lng: 9.3 }],
};
const collegamento = { id: "c1", stato: "ATTIVO", ruolo: "CLIENTE", remotoUrl: "https://piazza.example", remotoId: "abc", tokenUscente: encryptSecret("token"), vehiculosCondivisos: [] };

prisma.record.findUnique = async () => servicio;
prisma.record.findMany = async () => [];
prisma.locationPing.findMany = async () => [];
prisma.locationPing.findFirst = async () => null;
prisma.solicitudServicio.findFirst = async () =>
  solicitud && { ...solicitud, collegamento, record: { id: "r1", estado: servicio.estado, driver: null, vehicle: null, continuaciones: [] } };
prisma.solicitudServicio.update = async ({ data }) => Object.assign(solicitud, data);
prisma.solicitudServicio.updateMany = async ({ data }) => (Object.assign(solicitud, data), { count: 1 });
prisma.collegamento.update = async () => ({});
prisma.pruebaEntrega.findUnique = async () => null;

const CELULAR = { lat: 45.5, lng: 9.1 };
const conGpsDeVehiculo = () => [{ id: "p1", ts: new Date(AHORA - 60000).toISOString(), lat: 45.4, lng: 9.2, speed: 40 }];

beforeEach(() => {
  gpsVehiculo = [];
  origenes = [];
  tramos = [{ distance: 50000, duration: 3600 }];
  avisos = [];
  solicitud = { id: "s1", recordId: "r1", recordRemotoId: "remoto-1", collegamentoId: "c1", ultimoEnviado: null, llegadaEstimada: null };
});

describe("llegada estimada al retirar", () => {
  test("con GPS del vehiculo se usa ese, aunque el celular tambien mande posicion", async () => {
    gpsVehiculo = conGpsDeVehiculo();
    const llegada = await estimarLlegada("r1", { posicionCelular: CELULAR, now: AHORA });
    assert.deepEqual(llegada, { hora: new Date(AHORA + 3600000).toISOString(), fuente: "VEHICULO" });
    assert.deepEqual(origenes, ["9.2,45.4"]);
  });

  test("sin GPS del vehiculo se usa la posicion del celular", async () => {
    const llegada = await estimarLlegada("r1", { posicionCelular: CELULAR, now: AHORA });
    assert.equal(llegada.fuente, "CELULAR");
    assert.deepEqual(origenes, ["9.1,45.5"]);
  });

  test("sin ningun GPS no se inventa una hora", async () => {
    assert.equal(await estimarLlegada("r1", { now: AHORA }), null);
    assert.deepEqual(origenes, []);
  });

  test("es solo el tiempo de la ruta: sin recargo por trafico ni minutos por parada", async () => {
    const paradas = servicio.stops;
    servicio.stops = [...paradas, { orden: 2, direccion: "Via Milano 2", lat: 45.7, lng: 9.4 }];
    tramos = [{ distance: 25000, duration: 1800 }, { distance: 25000, duration: 1800 }];
    const llegada = await estimarLlegada("r1", { posicionCelular: CELULAR, now: AHORA });
    servicio.stops = paradas;
    assert.equal(llegada.hora, new Date(AHORA + 3600000).toISOString());
  });

  test("llega a la app conectada con su fuente", async () => {
    await avisarLlegadaEstimada("r1", () => estimarLlegada("r1", { posicionCelular: CELULAR, now: AHORA }));
    assert.equal(avisos.length, 1);
    assert.equal(avisos[0].arrivoStimato, new Date(AHORA + 3600000).toISOString());
    assert.equal(avisos[0].arrivoFonte, "TELEFONO");
    assert.equal(avisos[0].recordId, "remoto-1");
  });

  test("un servicio que no vino de otra app no consulta el GPS ni manda nada", async () => {
    solicitud = null;
    let calculado = false;
    await avisarLlegadaEstimada("r1", async () => (calculado = true));
    assert.equal(calculado, false);
    assert.equal(avisos.length, 0);
  });

  test("la posicion del celular solo vale con permiso del chofer y con precision razonable", () => {
    const body = { lat: "45.5", lng: "9.1", accuracy: "20" };
    assert.deepEqual(posicionDeRetiro({ gpsRespaldoPermitido: true }, body), CELULAR);
    assert.equal(posicionDeRetiro({ gpsRespaldoPermitido: false }, body), null);
    assert.equal(posicionDeRetiro({ gpsRespaldoPermitido: true }, { ...body, accuracy: "5000" }), null);
    assert.equal(posicionDeRetiro({ gpsRespaldoPermitido: true }, {}), null);
  });
});
