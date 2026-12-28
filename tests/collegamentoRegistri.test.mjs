// Tipos de servicio que el Owner deja ver a una app conectada (App Piazza): pruebas sin base (prisma simulado) del filtro, el formato que sale, los limites y los esquemas.
import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NODE_ENV = "test";
Object.assign(process.env, {
  DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://x:y@localhost:5432/none",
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

const { aRegistroCondiviso: aRegistro, fotoDelRegistro, impostaAree, rangoMes, registriCondivisi, sinImportes } = await import("../src/services/collegamentoRegistri.service.js");
const { areeSchema, registriRemotiSchema } = await import("../src/validators/collegamento.validator.js");
const { prisma } = await import("../src/config/prisma.js");
const { recordAreaWhere } = await import("../src/utils/areaAccess.js");

// Los casos de este archivo parten de un vehiculo marcado para la conexion (ver visibilidadCliente.test.mjs para los ocultos).
const aRegistroCondiviso = (r, opciones = {}) => aRegistro(r, { visibles: VISIBLES, ...opciones });

const VISIBLES = new Set(["CV627GV"]);
const registro = (extra = {}) => ({
  id: "r1",
  codigo: "172076185",
  estado: "IN_CONSEGNA",
  fechaServicio: new Date("2026-12-10T08:00:00Z"),
  eta: new Date("2026-12-10T09:30:00Z"),
  etaPendiente: false,
  destinazione: "Via Italia 9, 20900 Monza MB",
  ciudad: "Monza",
  pais: null,
  shipment: "SHP1",
  orderNumero: "ORD1",
  spedizzione: "DHL",
  extrasPiazzaZona: null,
  updatedAt: new Date("2026-12-10T08:30:00Z"),
  client: { nombre: "DHL" },
  driver: { nombre: "José", apellido: "Guizado", correoElectronico: "jose@x.it" },
  vehicle: { targa: "CV627GV" },
  stops: [{ direccion: "Milano Linate" }, { direccion: "Via Italia 9, 20900 Monza MB" }],
  // Campos economicos y personales que NUNCA deben salir aunque lleguen en la fila:
  precioKm: 1.2,
  kilometros: 40,
  peajes: 8,
  costoHotel: 50,
  ...extra,
});

test("un registro compartido solo lleva datos operativos", () => {
  const r = aRegistroCondiviso(registro());
  assert.deepEqual(Object.keys(r).sort(), [
    "aggiornatoAt", "area", "autista", "cliente", "ciudad", "codigo", "customer", "dataRitiro", "destino", "estado", "eta", "fechaServicio", "fermate", "id", "km",
    "numFoto", "numFotoConsegna", "numFotoRitiro", "orderNumero", "ritiro", "shipment", "tappe", "targa",
  ].sort());
  assert.equal(r.area, "DHL Milano");
  assert.equal(r.autista, "José Guizado");
  assert.equal(r.eta, "2026-12-10T09:30:00.000Z");
  const texto = JSON.stringify(r);
  for (const prohibido of ["precioKm", "peajes", "costoHotel", "kilometros", "jose@x.it", "1.2", "totalKm", "precio"]) assert.ok(!texto.includes(prohibido), prohibido);
});

test("sin chofer ni vehiculo asignados (Sin asignar) no se manda autista ni targa", () => {
  const r = aRegistroCondiviso(registro({ driver: { nombre: "Sin", apellido: "asignar", correoElectronico: "sin-asignar@sistema.interno" }, vehicle: { targa: "SIN-ASIGNAR" } }));
  assert.equal(r.autista, undefined);
  assert.equal(r.targa, undefined);
});

test("sin hora acordada no se inventa la ETA", () => {
  assert.equal(aRegistroCondiviso(registro({ etaPendiente: true })).eta, null);
});

test("si el servicio llego por la conexion lleva el id de la otra app y su ritiro", () => {
  const r = aRegistroCondiviso(registro(), { da: { recordRemotoId: "P-77", ritiro: "Magazzino Piazza" } });
  assert.equal(r.daPiazza, "P-77");
  assert.equal(r.ritiro, "Magazzino Piazza");
  assert.equal(aRegistroCondiviso(registro()).daPiazza, undefined);
});

test("los textos largos se recortan y el area sale de la clasificacion de Registros", () => {
  const r = aRegistroCondiviso(registro({ destinazione: "x".repeat(900), spedizzione: "AB_SERVICE" }));
  assert.equal(r.destino.length, 300);
  assert.equal(r.area, "AB Service");
  assert.equal(aRegistroCondiviso(registro({ spedizzione: "EXTRA_PIAZZA", extrasPiazzaZona: "ROMA" })).area, "Extras Piazza Roma");
});

test("el mes va de dia 1 a dia 1 en hora de Roma (invierno y verano)", () => {
  const dic = rangoMes("2026-12");
  assert.equal(dic.gte.toISOString(), "2026-11-30T23:00:00.000Z");
  assert.equal(dic.lt.toISOString(), "2026-12-31T23:00:00.000Z");
  const jul = rangoMes("2026-07");
  assert.equal(jul.gte.toISOString(), "2026-06-30T22:00:00.000Z");
  assert.equal(jul.lt.toISOString(), "2026-07-31T22:00:00.000Z");
});

test("esquemas: mes valido, limites y solo tipos de servicio conocidos", () => {
  assert.ok(registriRemotiSchema.safeParse({}).success);
  assert.ok(registriRemotiSchema.safeParse({ mese: "2026-12", limite: 200 }).success);
  assert.ok(!registriRemotiSchema.safeParse({ mese: "2026-13" }).success);
  assert.ok(!registriRemotiSchema.safeParse({ limite: 201 }).success);
  assert.ok(areeSchema.safeParse({ areas: [] }).success);
  assert.ok(areeSchema.safeParse({ areas: ["dhl-milano", "ab-service", "piazza-roma"] }).success);
  assert.ok(!areeSchema.safeParse({ areas: ["otra"] }).success);
  assert.ok(!areeSchema.safeParse({}).success);
});

// prisma simulado: se captura la consulta que se haria
const conPrisma = async (parches, fn) => {
  const originales = [];
  for (const [modelo, metodo, impl] of parches) {
    originales.push([modelo, metodo, prisma[modelo][metodo]]);
    prisma[modelo][metodo] = impl;
  }
  try {
    return await fn();
  } finally {
    for (const [modelo, metodo, orig] of originales) prisma[modelo][metodo] = orig;
  }
};

test("la otra app solo recibe los registros de los tipos marcados", async () => {
  let consulta;
  const riga = { id: "c1", stato: "ATTIVO", ruolo: "CLIENTE", areasCondivise: ["dhl-milano", "ab-service"] };
  const res = await conPrisma(
    [
      ["record", "findMany", async (q) => ((consulta = q), [registro()])],
      ["solicitudServicio", "findMany", async () => []],
    ],
    () => registriCondivisi(riga, { mese: "2026-12" })
  );
  assert.deepEqual(consulta.where.AND, recordAreaWhere({ cargo: "ADMIN", areasPermitidas: ["dhl-milano", "ab-service"] }).AND);
  assert.ok(consulta.where.fechaServicio.gte instanceof Date);
  assert.equal(res.registri.length, 1);
  assert.equal(res.nextCursor, null);
});

test("sin ningun tipo marcado no sale ningun registro", async () => {
  let consulta;
  await conPrisma(
    [
      ["record", "findMany", async (q) => ((consulta = q), [])],
      ["solicitudServicio", "findMany", async () => []],
    ],
    () => registriCondivisi({ id: "c1", stato: "ATTIVO", ruolo: "CLIENTE", areasCondivise: [] })
  );
  // Ademas del permiso, se excluyen los tramos de un paquete pasado entre choferes (se ven desde el servicio original).
  assert.deepEqual(consulta.where, { AND: [{ id: { in: [] } }], traspasoDesde: null });
});

test("una conexion que no esta activa no puede pedir registros", async () => {
  await assert.rejects(() => registriCondivisi({ id: "c1", stato: "SCOLLEGATO", ruolo: "CLIENTE", areasCondivise: ["dhl-milano"] }), { statusCode: 409 });
});

test("la paginacion avisa si hay mas y devuelve el cursor", async () => {
  const filas = Array.from({ length: 3 }, (_, i) => registro({ id: `r${i}` }));
  const res = await conPrisma(
    [
      ["record", "findMany", async () => filas],
      ["solicitudServicio", "findMany", async () => []],
    ],
    () => registriCondivisi({ id: "c1", stato: "ATTIVO", ruolo: "CLIENTE", areasCondivise: ["dhl-milano"] }, { limite: 2 })
  );
  assert.equal(res.registri.length, 2);
  assert.equal(res.nextCursor, "r1");
});

test("el Owner guarda los tipos sin repetidos y solo en una conexion activa", async () => {
  let guardado;
  const areas = await conPrisma(
    [
      ["collegamento", "findUnique", async () => ({ id: "c1", stato: "ATTIVO" })],
      ["collegamento", "update", async (q) => ((guardado = q), {})],
    ],
    () => impostaAree("c1", ["dhl-milano", "dhl-milano", "ab-service"])
  );
  assert.deepEqual(areas, ["dhl-milano", "ab-service"]);
  assert.deepEqual(guardado, { where: { id: "c1" }, data: { areasCondivise: ["dhl-milano", "ab-service"] } });
  await assert.rejects(() => conPrisma([["collegamento", "findUnique", async () => ({ id: "c1", stato: "IN_ATTESA" })]], () => impostaAree("c1", [])), { statusCode: 409 });
  await assert.rejects(() => conPrisma([["collegamento", "findUnique", async () => null]], () => impostaAree("zz", [])), { statusCode: 404 });
});

// ---- campos nuevos ----

test("descripcion, mercancia, nota y texto original salen recortados y sin dinero", () => {
  const texto = ["SHIPMENT: SHP1", "ORDER: ORD1", "Cliente: HP", "Pagato al 50%", "Extra onsite 40 \u20ac", "Consegnare al piano 2"].join("\n");
  const r = aRegistroCondiviso(registro({ descripcion: texto, comentarios: "Citofono rotto\nImporto 120 EUR", merceBultos: 3, mercePesoKg: 41.5, merceDimensiones: "120x80x60" }));
  assert.equal(r.merce, "3 colli · 41.5 kg · 120x80x60");
  assert.equal(r.note, "Citofono rotto");
  assert.ok(r.descrizione.includes("Consegnare al piano 2"));
  assert.equal(r.testoOrigine, r.descrizione);
  for (const t of [r.descrizione, r.testoOrigine, r.note]) assert.ok(!/\u20ac|EUR|Pagato|Importo|\b40\b|\b120\b/.test(t), t);
  assert.equal(aRegistroCondiviso(registro({ descripcion: "SHP1\n" + "a\n".repeat(3000) })).descrizione.length <= 1000, true);
  assert.equal(sinImportes("3 EUR-pallet"), "3 EUR-pallet");
});

test("una descripcion escrita a mano no se presenta como texto original", () => {
  assert.equal(aRegistroCondiviso(registro({ descripcion: "Entrega urgente" })).testoOrigine, undefined);
  assert.equal(aRegistroCondiviso(registro({ descripcion: "linea\nlinea\nlinea" })).testoOrigine, undefined);
  // El de una app conectada es un resumen armado por Gamonal, no el texto original.
  assert.equal(aRegistroCondiviso(registro({ descripcion: "Codice Piazza: SHP1\nb\nc", solicitud: { collegamentoId: "otra" } })).testoOrigine, undefined);
  assert.equal(aRegistroCondiviso(registro(), { textoLectura: "RITIRO ... CONSEGNA ..." }).testoOrigine, "RITIRO ... CONSEGNA ...");
});

test("el recojo de un servicio propio es una direccion: pedido, salida, deposito del tipo o primera parada", () => {
  assert.equal(aRegistroCondiviso(registro()).ritiro, "Via Walter Tobagi, 8, 20068 Bettola-Zeloforamagno MI");
  assert.match(aRegistroCondiviso(registro({ extrasPiazzaZona: "ROMA" })).ritiro, /^Via Gaspare D'Urso, 94/);
  assert.equal(aRegistroCondiviso(registro({ spedizzione: "AB_SERVICE" })).ritiro, "45.375639, 9.799305");
  assert.equal(aRegistroCondiviso(registro({ salidaDireccion: "Via Roma 1, Lodi", salidaLat: 45.3, salidaLng: 9.5 })).ritiro, "Via Roma 1, Lodi");
  assert.equal(aRegistroCondiviso(registro({ solicitud: { ritiro: "Magazzino X, Pero" } })).ritiro, "Magazzino X, Pero");
  const piazza = registro({ spedizzione: "EXTRA_PIAZZA", stops: [{ orden: 1, direccion: "Ritiro A", lat: 1, lng: 1 }, { orden: 2, direccion: "Consegna B", lat: 2, lng: 2 }] });
  assert.equal(aRegistroCondiviso(piazza).ritiro, "Ritiro A");
  assert.equal(aRegistroCondiviso({ ...piazza, stops: [piazza.stops[1]] }).ritiro, undefined);
});

test("cliente final: la ficha del servicio, o lo escrito en el pedido si la ficha es un comodin", () => {
  assert.equal(aRegistroCondiviso(registro({ client: { nombre: "HP" } })).customer, "HP");
  assert.equal(aRegistroCondiviso(registro({ client: { nombre: "ab" }, solicitud: { cliente: "Polyglass" } })).customer, "Polyglass");
  assert.equal(aRegistroCondiviso(registro({ client: { nombre: "ab" } })).customer, undefined);
  assert.equal(aRegistroCondiviso(registro({ client: { nombre: "Piazza Spedizioni", collegamento: { id: "c1" } } })).customer, undefined);
});

// ---- las rutas reales por HTTP, con la base simulada ----

const express = (await import("express")).default;
const { pubblico } = await import("../src/routes/collegamento.routes.js");
const { errorHandler } = await import("../src/middlewares/errorHandler.js");
const { sha256 } = await import("../src/services/collegamentoInvio.service.js");

const TOKEN = "t".repeat(40);
const archivo = (id, tipoArchivo, ext) => ({ id, tipoArchivo, archivoKey: `records/r1/${tipoArchivo}-${id}.${ext}`, createdAt: new Date("2026-12-19T10:00:00Z") });
const FOTOS = [archivo("f1", "BOLLA", "webp"), archivo("f2", "FOTO_ENTREGA", "pdf"), archivo("f3", "FOTO_ENTREGA", "png")];

test("por HTTP: token, permisos, fotos, numFoto y limite compartido", async () => {
  let conexion = { id: "c-http", stato: "ATTIVO", ruolo: "CLIENTE", areasCondivise: ["dhl-milano"], tokenEntranteHash: sha256(TOKEN) };
  let consultaFoto;
  let filasFoto = FOTOS;
  const app = express();
  app.use(express.json());
  app.use("/p", pubblico);
  app.use(errorHandler);
  const server = app.listen(0);
  const pide = async (ruta, token = TOKEN) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/p/c-http${ruta}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: "{}",
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    await conPrisma(
      [
        ["collegamento", "findUnique", async () => conexion],
        ["record", "findMany", async () => [registro({ files: FOTOS })]],
        ["record", "findFirst", async (q) => ((consultaFoto = q), q.where.id === "r1" ? { files: filasFoto } : null)],
      ],
      async () => {
        assert.equal((await pide("/registri/r1/foto", "malo")).status, 401);

        const lista = await pide("/registri");
        const fotos = await pide("/registri/r1/foto");
        assert.equal(fotos.status, 200);
        // El png no se ofrece ni se cuenta.
        assert.equal(lista.json.data.registri[0].numFoto, 2);
        assert.equal(fotos.json.data.foto.length, 2);
        assert.deepEqual(consultaFoto.where, { id: "r1", ...recordAreaWhere({ cargo: "ADMIN", areasPermitidas: ["dhl-milano"] }) });
        const [bolla, entrega] = fotos.json.data.foto;
        assert.deepEqual({ ...bolla, url: undefined }, { id: "f1", tipo: "BOLLA", url: undefined, esPdf: false, creatoAt: "2026-12-19T10:00:00.000Z" });
        assert.equal(entrega.esPdf, true);
        for (const f of fotos.json.data.foto) {
          const url = new URL(f.url);
          assert.equal(url.protocol, "https:");
          assert.ok(url.hostname.endsWith(".r2.cloudflarestorage.com"), url.hostname);
          assert.match(url.pathname, /\.(webp|pdf)$/);
          assert.equal(url.username + url.password, "");
          assert.equal(url.searchParams.get("X-Amz-Expires"), "900");
          assert.ok(f.url.length < 4000);
        }

        filasFoto = [];
        assert.deepEqual((await pide("/registri/r1/foto")).json.data, { foto: [] });
        // Registro que no existe o de un tipo no compartido: la consulta filtrada no lo devuelve.
        assert.equal((await pide("/registri/otro/foto")).status, 404);

        conexion = { ...conexion, stato: "SCOLLEGATO" };
        assert.equal((await pide("/registri/r1/foto")).status, 409);
        conexion = { ...conexion, stato: "ATTIVO" };

        // 30 por minuto entre los dos endpoints: hasta aqui van 5 con token valido.
        const estados = [];
        for (let i = 0; i < 26; i += 1) estados.push((await pide(i % 2 ? "/registri" : "/registri/r1/foto")).status);
        assert.equal(estados.filter((e) => e === 200).length, 25);
        assert.equal(estados.at(-1), 429);
      }
    );
  } finally {
    server.close();
  }
});

// ---- datos de "Editar servicio": km, tipo, aplicacion, fecha retiro, mercancia, paradas, fotos ----

const completo = () =>
  registro({
    kilometros: 74,
    tipoPedido: "ASAP",
    aplicativo: "MILANO_3",
    fechaRetiro: new Date("2026-12-10T06:15:00Z"),
    mercePesoKg: 41.5,
    merceDimensiones: "120x80x60",
    merceBultos: 3,
    precioKm: 1.2,
    totalKm: 88,
    stops: [{ orden: 1, direccion: "Milano Linate" }, { orden: 2, direccion: "Via Italia 9, 20900 Monza MB" }],
    files: [archivo("a", "BOLLA", "webp"), archivo("b", "BOLLA", "jpg"), archivo("c", "FOTO_ENTREGA", "pdf"), archivo("d", "FOTO_ENTREGA", "png"), archivo("e", "CMR", "webp")],
  });

test("un servicio con todos los datos lleva los 10 puntos con los nombres exactos", () => {
  const r = aRegistroCondiviso(completo());
  assert.strictEqual(r.km, 74);
  assert.equal(r.urgenza, "ASAP");
  assert.equal(r.applicazione, "MILANO 3");
  assert.equal(r.dataRitiro, "2026-12-10T06:15:00.000Z");
  assert.strictEqual(r.pesoKg, 41.5);
  assert.equal(r.dimensioni, "120x80x60");
  assert.strictEqual(r.colli, 3);
  assert.deepEqual(r.fermate, [
    { magazzino: null, destinazione: null, indirizzo: "Milano Linate" },
    // El destino del servicio es esa misma direccion: no se repite como nombre.
    { magazzino: null, destinazione: null, indirizzo: "Via Italia 9, 20900 Monza MB" },
  ]);
  assert.deepEqual(r.tappe, ["Milano Linate", "Via Italia 9, 20900 Monza MB"]);
  assert.equal(r.targa, "CV627GV");
  // Bolla y entrega, sin el png ni documentos de otro tipo; el total es la suma.
  assert.deepEqual([r.numFoto, r.numFotoRitiro, r.numFotoConsegna], [3, 2, 1]);
  assert.equal(r.numFoto, r.numFotoRitiro + r.numFotoConsegna);
});

test("la ultima parada lleva el nombre del destino cuando es distinto a su direccion", () => {
  const r = aRegistroCondiviso(registro({ destinazione: "Navetta Settala", stops: [{ orden: 1, direccion: "Via Roma 1, Settala MI" }] }));
  assert.deepEqual(r.fermate, [{ magazzino: null, destinazione: "Navetta Settala", indirizzo: "Via Roma 1, Settala MI" }]);
});

test("un servicio sin datos opcionales no falla: sin km, mercancia ni fotos; dataRitiro null", () => {
  const r = aRegistroCondiviso(registro({ kilometros: null, stops: [], files: [], client: null }));
  for (const campo of ["km", "urgenza", "applicazione", "pesoKg", "dimensioni", "colli", "fermate"]) assert.equal(r[campo], undefined, campo);
  assert.strictEqual(r.dataRitiro, null);
  assert.deepEqual([r.numFoto, r.numFotoRitiro, r.numFotoConsegna], [0, 0, 0]);
  // 0, negativos y valores fuera de rango son "sin dato".
  const raros = aRegistroCondiviso(registro({ kilometros: 0, mercePesoKg: -2, merceBultos: 0 }));
  assert.equal(raros.km, undefined);
  assert.equal(raros.pesoKg, undefined);
  assert.equal(raros.colli, undefined);
  assert.equal(aRegistroCondiviso(registro({ kilometros: 100001 })).km, undefined);
  assert.strictEqual(aRegistroCondiviso(registro({ kilometros: 74.004 })).km, 74);
});

test("los maximos de longitud se respetan y no salen importes", () => {
  const largo = "x".repeat(900);
  const r = aRegistroCondiviso(
    completo()
  );
  const mucho = aRegistroCondiviso(
    registro({
      tipoPedido: largo,
      merceDimensiones: largo,
      destinazione: largo,
      stops: Array.from({ length: 40 }, (_, i) => ({ orden: i + 1, direccion: `${largo} ${i}` })),
      files: Array.from({ length: 130 }, (_, i) => archivo(`f${i}`, "BOLLA", "webp")),
    })
  );
  assert.ok(mucho.urgenza.length <= 40);
  assert.ok(mucho.dimensioni.length <= 100);
  assert.equal(mucho.fermate.length, 30);
  for (const f of mucho.fermate) {
    assert.ok(f.indirizzo.length <= 300);
    assert.ok((f.destinazione ?? "").length <= 150);
  }
  assert.ok(mucho.numFoto <= 100);
  // Ningun campo de dinero, ni por nombre ni por valor (precioKm 1.2, totalKm 88).
  const texto = JSON.stringify(r);
  for (const prohibido of ["precio", "totalKm", "importe", "factura", "\"88\"", ":88", "1.2"]) assert.ok(!texto.includes(prohibido), prohibido);
});

test("por HTTP: la lista lleva km y numFoto igual a lo que devuelve /foto", async () => {
  const conexion = { id: "c-km", stato: "ATTIVO", ruolo: "CLIENTE", areasCondivise: ["dhl-milano"], tokenEntranteHash: sha256(TOKEN) };
  const fila = completo();
  const app = express();
  app.use(express.json());
  app.use("/p", pubblico);
  app.use(errorHandler);
  const server = app.listen(0);
  const pide = async (ruta) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/p/c-km${ruta}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: "{}" });
    return res.json();
  };
  try {
    await conPrisma(
      [
        ["collegamento", "findUnique", async () => conexion],
        ["record", "findMany", async () => [fila]],
        ["record", "findFirst", async () => ({ files: fila.files })],
      ],
      async () => {
        const lista = (await pide("/registri")).data.registri[0];
        const fotos = (await pide("/registri/r1/foto")).data.foto;
        assert.strictEqual(lista.km, 74);
        assert.equal(lista.numFoto, fotos.length);
        assert.equal(fotos.filter((f) => f.tipo === "BOLLA").length, lista.numFotoRitiro);
        assert.equal(fotos.filter((f) => f.tipo === "FOTO_ENTREGA").length, lista.numFotoConsegna);
      }
    );
  } finally {
    server.close();
  }
});
