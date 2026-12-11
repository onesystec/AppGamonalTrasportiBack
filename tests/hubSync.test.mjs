import assert from "node:assert/strict";
import test from "node:test";
import { cambiosDeFicha, cambiosDeKm, camposDelHubCambiados, claveDocHub, fichaDesdeHub, firmaDeKey, flotaDesdeHub, hubAppUrl, hubSyncEnabled, planDocs, planFlota, planWorkers } from "../src/utils/hubSync.js";

test("la sincronizacion solo corre con HUB_SYNC=1, HUB_URL y clave", () => {
  assert.equal(hubSyncEnabled(undefined, "https://h", "k"), false);
  assert.equal(hubSyncEnabled("1", "", "k"), false);
  assert.equal(hubSyncEnabled("1", "https://h", ""), false);
  assert.equal(hubSyncEnabled("1", "https://h", "k"), true);
  assert.equal(hubAppUrl("https://h/", "trasporti", "vehiculos"), "https://h/api/v1/apps/trasporti/vehiculos");
});

test("personas: enlaza por correo, actualiza lo que cambia y nunca duplica ni crea", () => {
  const users = [{ id: "u1", nombre: "Ana", apellido: "Perez", numeroCelular: "111", correoElectronico: "Ana@X.it" }];
  const { cambios, sinCuenta } = planWorkers(users, [
    { nombre: "Ana", apellidos: "Perez Gil", telefono: "222", email: "ana@x.it" },
    { nombre: "Ana", apellidos: "Otra", telefono: "9", email: "ANA@x.it" }, // correo repetido: se ignora
    { nombre: "Luis", apellidos: "", telefono: "5", email: "luis@x.it" },
    { nombre: "Sin correo", email: null },
  ]);
  assert.deepEqual(cambios, [{ id: "u1", data: { apellido: "Perez Gil", numeroCelular: "222" } }]);
  assert.deepEqual(sinCuenta.map((s) => s.motivo), ["sin_cuenta", "sin_email"]);
});

test("personas: valores vacios del hub no borran nada", () => {
  const users = [{ id: "u1", nombre: "Ana", apellido: "P", numeroCelular: "111", correoElectronico: "a@x.it" }];
  assert.deepEqual(planWorkers(users, [{ nombre: "", apellidos: "", telefono: "", email: "a@x.it" }]).cambios, []);
});

const d = (s) => new Date(`${s}T00:00:00.000Z`);
const aqui = (o) => ({ combustible: null, poliza: null, rTecnica: null, estado: "DISPONIBLE", empresa: "GAMONAL", hubId: null, archivado: false, ...o });
const hub = (o) => ({ activo: true, estado: "activo", empresa: "INDIVIDUAL", placaPendiente: false, vencimientos: { seguro: null, revision: null }, ...o });

test("flota: el interruptor necesita HUB_SYNC=1, la direccion y una clave", () => {
  assert.equal(flotaDesdeHub({ HUB_SYNC: "1", HUB_URL: "https://h", HUB_SYNC_KEY: "k" }), true);
  assert.equal(flotaDesdeHub({ HUB_SYNC: "1", HUB_URL: "https://h", HUB_API_KEY: "k" }), true);
  assert.equal(flotaDesdeHub({ HUB_URL: "https://h", HUB_SYNC_KEY: "k" }), false);
});

test("flota: enlaza por matricula la primera vez y el hub manda en modelo, estado, empresa y vencimientos", () => {
  const p = planFlota([aqui({ id: "v1", targa: "FM342HY", modelo: "FORD - TRANSIT CONNET", estado: "DISPONIBLE" })], [
    hub({ id: 21, targa: "FM342HY", marca: "FORD", modelo: "TRANSIT", estado: "fuera_servicio", empresa: "PIAZZA", vencimientos: { seguro: "2026-10-27", revision: "2027-11-30" } }),
  ]);
  assert.deepEqual(p.crear, []);
  assert.equal(p.actualizar.length, 1);
  assert.deepEqual(p.actualizar[0].data, { hubId: 21, estado: "FUERA_DE_SERVICIO", empresa: "PIAZZA", poliza: d("2026-10-27"), rTecnica: d("2027-11-30") });
});

test("flota: combustible y categoria los manda GMNL; si alla estan vacios se deja el de aqui", () => {
  const p = planFlota([
    aqui({ id: "v1", targa: "AA111AA", modelo: "Fiat Panda", combustible: "BENZINA", categoria: "AUTO_FURGONCINO", hubId: 1 }),
    aqui({ id: "v2", targa: "BB222BB", modelo: "Fiat Panda", hubId: 2 }),
    aqui({ id: "v3", targa: "CC333CC", modelo: "Fiat Panda", combustible: "DIESEL", categoria: "H1_L1", hubId: 3 }),
    aqui({ id: "v4", targa: "DD444DD", modelo: "Fiat Panda", combustible: "DIESEL", categoria: "H2_L2", hubId: 4 }),
  ], [
    hub({ id: 1, targa: "AA111AA", marca: "FIAT", modelo: "PANDA", combustible: "diesel", categoriaConsumo: "h2_l2" }),
    hub({ id: 2, targa: "BB222BB", marca: "FIAT", modelo: "PANDA", combustible: "diesel", categoriaConsumo: "casonato" }),
    hub({ id: 3, targa: "CC333CC", marca: "FIAT", modelo: "PANDA", combustible: null, categoriaConsumo: null }),
    hub({ id: 4, targa: "DD444DD", marca: "FIAT", modelo: "PANDA", combustible: "METANO", categoriaConsumo: "otra" }),
  ]);
  assert.deepEqual(p.actualizar.map((a) => [a.targa, a.data]), [
    ["AA111AA", { combustible: "DIESEL", categoria: "H2_L2" }],
    ["BB222BB", { combustible: "DIESEL", categoria: "CASONATO" }],
  ]);
});

test("flota: un modelo de aqui con mas detalle no se reemplaza, y los vacios del hub no borran nada", () => {
  const p = planFlota([aqui({ id: "v1", targa: "CV627GV", modelo: "MERCEDES BENZ", poliza: d("2026-12-28"), hubId: 18 })], [
    hub({ id: 18, targa: "CV627GV", marca: "MERCEDES", modelo: "", estado: "otro", empresa: "", vencimientos: { seguro: null, revision: null } }),
  ]);
  assert.deepEqual(p.actualizar, []);
});

test("flota: si el hub cambia la matricula, se renombra el mismo vehiculo (mismo id: no se pierden sus servicios)", () => {
  const p = planFlota([aqui({ id: "v1", targa: "HE364YF", modelo: "ISUZU", hubId: 9 })], [hub({ id: 9, targa: "HE364YG", marca: "ISUZU", modelo: "" })]);
  assert.deepEqual(p.actualizar[0].data, { targa: "HE364YG" });
  assert.equal(p.actualizar[0].id, "v1");
});

test("flota: una placa pendiente del hub no se crea ni pisa una matricula real", () => {
  const p = planFlota([aqui({ id: "v1", targa: "GZ992SA", modelo: "Peugeot", hubId: 13 })], [
    hub({ id: 12, targa: "PEND-GA006", placaPendiente: true }),
    hub({ id: 13, targa: "PEND-GA007", placaPendiente: true, marca: "PEUGEOT", modelo: "" }),
  ]);
  assert.deepEqual(p.crear, []);
  assert.deepEqual(p.actualizar, []);
  assert.equal(p.omitidos.length, 1);
});

test("flota: crea lo que falta (area Sin asignar, para completarla aqui) y no crea lo dado de baja", () => {
  const p = planFlota([], [
    hub({ id: 37, targa: "GX945GX", marca: "VOLKSWAGEN", modelo: "", estado: "prestamo", empresa: "PIAZZA", combustible: "diesel" }),
    hub({ id: 50, targa: "ZZ000ZZ", activo: false, estado: "baja" }),
    hub({ id: 51, targa: "YY000YY", marca: "", modelo: "", estado: "en_mecanica", vencimientos: { seguro: "2026-11-27", revision: null } }),
  ]);
  assert.deepEqual(p.crear.map((c) => c.targa), ["GX945GX", "YY000YY"]);
  assert.deepEqual(p.crear[0].data, { targa: "GX945GX", hubId: 37, modelo: "VOLKSWAGEN", area: "SIN_ASIGNAR", estado: "DISPONIBLE", combustible: "DIESEL", categoria: null, empresa: "PIAZZA", poliza: null, rTecnica: null, mostrarEnMapa: true });
  assert.equal(p.crear[1].data.modelo, "Por completar");
  assert.equal(p.crear[1].data.estado, "EN_MANTENIMIENTO");
  assert.deepEqual(p.crear[1].data.poliza, d("2026-11-27"));
});

test("flota: archiva (nunca borra) lo dado de baja o lo que ya no es de Express; lo nunca enlazado solo se informa", () => {
  const locales = [
    aqui({ id: "a", targa: "AA000AA", modelo: "X", hubId: 1 }),
    aqui({ id: "b", targa: "BB000BB", modelo: "X", hubId: 2 }),
    aqui({ id: "c", targa: "CC000CC", modelo: "X", hubId: 3 }),
    aqui({ id: "d", targa: "DD000DD", modelo: "X", hubId: 4 }),
    aqui({ id: "n", targa: "NOLEGGIO/OTRO", modelo: "Generico" }),
  ];
  const p = planFlota(locales, [hub({ id: 1, targa: "AA000AA", activo: false, estado: "baja" }), hub({ id: 3, targa: "CC000CC" }), hub({ id: 4, targa: "DD000DD" })]);
  assert.deepEqual(p.archivar.map((a) => a.targa).sort(), ["AA000AA", "BB000BB"]);
  assert.deepEqual(p.soloAqui, ["NOLEGGIO/OTRO"]);
  assert.equal(p.archivoFrenado, null);
});

test("flota: vuelve a la lista si el hub lo reactiva", () => {
  const p = planFlota([aqui({ id: "a", targa: "AA000AA", modelo: "X", hubId: 1, archivado: true })], [hub({ id: 1, targa: "AA000AA" })]);
  assert.deepEqual(p.actualizar[0].data, { archivado: false, mostrarEnMapa: true });
});

test("flota: freno: una lista vacia o un archivado masivo no archiva nada", () => {
  const locales = Array.from({ length: 12 }, (_, i) => aqui({ id: `v${i}`, targa: `AA${100 + i}AA`, modelo: "X", hubId: i + 1 }));
  const vacia = planFlota(locales, []);
  assert.deepEqual(vacia.archivar, []);
  assert.equal(vacia.archivoFrenado.pendientes.length, 12);
  const masivo = planFlota(locales, locales.slice(0, 4).map((v) => hub({ id: v.hubId, targa: v.targa })));
  assert.deepEqual(masivo.archivar, []);
  assert.equal(masivo.archivoFrenado.tope, 3);
});

test("flota: dos vehiculos del hub no pueden quedarse con el mismo de aqui", () => {
  const p = planFlota([aqui({ id: "v1", targa: "AA111AA", modelo: "X", hubId: 5 })], [hub({ id: 6, targa: "AA111AA" })]);
  assert.deepEqual(p.crear, []);
  assert.equal(p.omitidos[0].motivo, "esa matricula ya esta enlazada con otro vehiculo del hub");
});

test("edicion aqui: solo se bloquea lo que de verdad cambia de los datos que manda GMNL", () => {
  const v = { targa: "FM342HY", modelo: "FORD TRANSIT", estado: "DISPONIBLE", empresa: "GAMONAL", poliza: d("2026-10-27"), rTecnica: null };
  assert.deepEqual(camposDelHubCambiados(v, { targa: "fm 342 hy", modelo: "FORD TRANSIT", poliza: d("2026-10-27"), area: "DHL", mostrarEnMapa: false }), []);
  assert.deepEqual(camposDelHubCambiados(v, { modelo: "Ford Transit Connect", estado: "EN_MANTENIMIENTO", rTecnica: d("2027-01-01") }), ["modelo", "estado", "rTecnica"]);
});

test("edicion aqui: combustible y categoria de un vehiculo enlazado solo se ven (aunque esten vacios)", () => {
  const con = { targa: "A", modelo: "M", combustible: "DIESEL", categoria: "H1_L1" };
  assert.deepEqual(camposDelHubCambiados(con, { combustible: "DIESEL", categoria: "H1_L1" }), []);
  assert.deepEqual(camposDelHubCambiados(con, { combustible: "BENZINA", categoria: "H2_L2" }), ["combustible", "categoria"]);
  assert.deepEqual(camposDelHubCambiados({ ...con, combustible: null, categoria: null }, { combustible: "BENZINA", categoria: "CASONATO" }), ["combustible", "categoria"]);
});

const F1 = "a".repeat(32), F2 = "b".repeat(32);
const docHub = (firma, mime = "application/pdf", bytes = 1000) => ({ firma, mime, nombre: "x", bytes });

test("documentos: el Libretto y el Seguro de GMNL se bajan solo si cambio la firma", () => {
  const locales = [
    { id: "v1", hubId: 1, archivado: false, libretoKey: null, assicurazioneKey: claveDocHub("v1", "assicurazione", F1, "application/pdf") },
    { id: "v2", hubId: 2, archivado: false, libretoKey: "vehiculos/v2/libreto-1700000000000-uuid.pdf", assicurazioneKey: null },
    { id: "v3", hubId: null, archivado: false, libretoKey: null, assicurazioneKey: null },
  ];
  const hub = [
    { id: 1, documentos: { libretto: docHub(F1, "image/jpeg"), seguro: docHub(F1) } }, // seguro ya esta al dia
    { id: 2, documentos: { libretto: docHub(F2), seguro: null } }, // el manual se reemplaza por el de GMNL
    { id: 3, documentos: { libretto: docHub(F1), seguro: docHub(F1) } }, // sin enlazar: no se toca
  ];
  const { descargar, omitidos } = planDocs(locales, hub);
  assert.deepEqual(descargar.map((d) => [d.id, d.documento, d.campo, d.firma]), [["v1", "libretto", "libretoKey", F1], ["v2", "libretto", "libretoKey", F2]]);
  assert.equal(descargar[1].keyAnterior, "vehiculos/v2/libreto-1700000000000-uuid.pdf");
  assert.deepEqual(omitidos, []);
  // idempotente: con las keys nuevas no queda nada por bajar
  const luego = locales.map((v) => (v.id === "v1" ? { ...v, libretoKey: claveDocHub("v1", "libreto", F1, "image/jpeg") } : v.id === "v2" ? { ...v, libretoKey: claveDocHub("v2", "libreto", F2, "application/pdf") } : v));
  assert.deepEqual(planDocs(luego, hub).descargar, []);
});

test("documentos: sin archivo en GMNL no se toca el de aqui; firma o tipo raros se omiten", () => {
  const locales = [{ id: "v1", hubId: 1, archivado: false, libretoKey: "vehiculos/v1/libreto-1-u.pdf", assicurazioneKey: null }, { id: "v9", hubId: 9, archivado: true, libretoKey: null, assicurazioneKey: null }];
  const hub = [
    { id: 1, documentos: { libretto: null, seguro: docHub("xyz") } },
    { id: 9, documentos: { libretto: docHub(F1) } }, // archivado: nada
  ];
  const r = planDocs(locales, hub);
  assert.deepEqual(r.descargar, []);
  assert.equal(r.omitidos.length, 1);
  assert.equal(planDocs(locales, [{ id: 1, documentos: { libretto: docHub(F1, "text/html") } }]).omitidos.length, 1);
  assert.equal(planDocs(locales, [{ id: 1 }]).descargar.length, 0); // hub viejo sin "documentos"
});

test("documentos: la firma viaja en la key del archivo", () => {
  assert.equal(firmaDeKey(claveDocHub("v1", "libreto", F1, "image/png")), F1);
  assert.equal(claveDocHub("v1", "libreto", F1, "image/png"), `vehiculos/v1/libreto-gmnl-${F1}.png`);
  assert.equal(firmaDeKey("vehiculos/v1/libreto-1700-uuid.pdf"), null);
  assert.equal(firmaDeKey(null), null);
});

test("km: GMNL manda el odometro y el proximo service del vehiculo; sin odometro no se toca nada", () => {
  assert.deepEqual(cambiosDeKm({ kmActual: 100, kmUltimoMantenimiento: 0 }, { odometro: 100, proximoService: 20000 }), {}); // ya igual
  assert.deepEqual(cambiosDeKm({ kmActual: 100, kmUltimoMantenimiento: 5000 }, { odometro: 150.5, proximoService: 45000 }), { kmActual: 150.5, kmUltimoMantenimiento: 25000 });
  assert.deepEqual(cambiosDeKm({ kmActual: 100, kmUltimoMantenimiento: 5000 }, { odometro: null, proximoService: null }), {});
  assert.deepEqual(cambiosDeKm({ kmActual: 100 }, null), {});
  assert.deepEqual(cambiosDeKm({ kmActual: null, kmUltimoMantenimiento: null }, { odometro: 0, proximoService: 10000 }), { kmActual: 0, kmUltimoMantenimiento: 0 }); // proximo service antes del intervalo: no negativo
  const v = { kmActual: 10, kmUltimoMantenimiento: 0, kmGmnl: true };
  assert.deepEqual(camposDelHubCambiados(v, { kmActual: 10 }), []);
  assert.deepEqual(camposDelHubCambiados(v, { kmActual: 99, kmUltimoMantenimiento: 5 }), ["kmActual", "kmUltimoMantenimiento"]);
  // Sin odometro en GMNL los km siguen siendo de aqui: se pueden cambiar.
  assert.deepEqual(camposDelHubCambiados({ ...v, kmGmnl: false }, { kmActual: 99, kmUltimoMantenimiento: 5 }), []);
});

test("ficha: se copia lo de GMNL, vacio queda en null y un hub viejo sin ficha no cambia nada", () => {
  const h = { marca: " Fiat ", tipo: "furgon", anio: 2021, ficha: { vin: "ZFA1", codigo: "", notas: "ok", estadoNota: null, fechaCompra: "2021-05-04", titular: "Gamonal", companiaSeguro: "Axa", estadoCobertura: "vigente" }, vencimientos: { bollo: "2027-01-31", otro: null } };
  const f = fichaDesdeHub(h);
  assert.equal(f.marca, "Fiat");
  assert.equal(f.codigo, null);
  assert.equal(f.fechaCompra.toISOString().slice(0, 10), "2021-05-04");
  assert.equal(f.bolloVence.toISOString().slice(0, 10), "2027-01-31");
  assert.equal(f.otroDocVence, null);
  const igual = { ...f, codigo: null };
  assert.deepEqual(cambiosDeFicha(igual, f), {});
  assert.deepEqual(Object.keys(cambiosDeFicha({ ...igual, marca: "Ford", bolloVence: null, titular: "X" }, f)).sort(), ["bolloVence", "marca", "titular"]);
  assert.equal(fichaDesdeHub({ id: 1 }), null);
  assert.deepEqual(cambiosDeFicha(igual, null), {});
});

test("planFlota: crea y actualiza con la ficha y los km de GMNL", () => {
  const hub = [{ id: 7, targa: "AB123CD", marca: "Fiat", modelo: "Ducato", estado: "activo", ficha: { vin: "V1" }, km: { odometro: 500, proximoService: 30000 }, vencimientos: {} }];
  const nuevo = planFlota([], hub).crear[0].data;
  assert.equal(nuevo.kmGmnl, true);
  assert.ok(!planFlota([], [{ ...hub[0], km: null }]).crear[0].data.kmGmnl);
  assert.equal(nuevo.marca, "Fiat"); assert.equal(nuevo.vin, "V1"); assert.equal(nuevo.kmActual, 500); assert.equal(nuevo.kmUltimoMantenimiento, 10000);
  const local = { id: "v1", targa: "AB123CD", modelo: "Fiat Ducato", hubId: 7, archivado: false, estado: "DISPONIBLE", kmActual: 400, kmUltimoMantenimiento: 10000, marca: "Fiat", vin: null };
  const act = planFlota([local], hub).actualizar[0];
  assert.deepEqual(act.campos.sort(), ["kmActual", "kmGmnl", "vin"]);
  // si GMNL deja de mandar odometro, el vehiculo vuelve a contar sus km aqui
  const sinKm = planFlota([{ ...local, kmGmnl: true, kmActual: 500, vin: "V1" }], [{ ...hub[0], km: null }]).actualizar[0];
  assert.deepEqual(sinKm.data, { kmGmnl: false });
});

test("documentos: Bollo, Otro documento y la foto tambien se bajan, cada uno a su campo", () => {
  const locales = [{ id: "v1", hubId: 1, archivado: false, libretoKey: null, assicurazioneKey: null, bolloKey: null, otroDocKey: null, imagenKey: "vehiculos/v1/imagen-1-u.webp" }];
  const hub = [{ id: 1, documentos: { bollo: docHub(F1), otro: docHub(F2, "image/png") }, foto: docHub(F1, "image/jpeg") }];
  const { descargar } = planDocs(locales, hub);
  assert.deepEqual(descargar.map((d) => [d.campo, d.ruta]), [["bolloKey", "documentos/bollo"], ["otroDocKey", "documentos/otro"], ["imagenKey", "foto"]]);
  assert.equal(descargar[2].keyAnterior, "vehiculos/v1/imagen-1-u.webp");
  assert.equal(claveDocHub("v1", "imagen", F1, "image/jpeg"), `vehiculos/v1/imagen-gmnl-${F1}.jpg`);
});
