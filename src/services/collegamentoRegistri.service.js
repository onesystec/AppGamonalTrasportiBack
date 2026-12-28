import { AREA_LABELS } from "../constants/areas.js";
import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_CORREO } from "../constants/sinAsignar.js";
import { DEPOT_ORIGIN } from "../constants/depot.js";
import { primeraParada, recojoDeclarado, SALIDA_DHL_ROMA } from "../constants/salidaPorDefecto.js";
import { SIN_CLIENTE_NOMBRE } from "../constants/sinAsignar.js";
import { WORK_PLACES } from "../constants/workPlaces.js";
import { AppError } from "../utils/AppError.js";
import { recordAreaKey, recordAreaWhere } from "../utils/areaAccess.js";
import { romeLocalToDate } from "../utils/romeTime.js";
import { targaParaCliente, targasVisiblesDe } from "../utils/visibilidadCliente.js";
import { LIMITES_VIVO, recorta } from "./collegamentoVivo.service.js";
import { TIPO_TEXTO_EXTRA } from "./lecturaTexto.js";
import { getSignedUrlForKey } from "./storage.service.js";
import { aVistaCliente, MARCA_DE_PASE, SIN_TRAMOS_DE_PASE } from "./relevoCliente.service.js";

// Tipos de servicio (DHL Milano, Extras Piazza Roma, AB Service...) cuyos registros puede ver una app conectada (App Piazza). El Owner marca los TIPOS con casillas
// (Collegamento.areasCondivise); todo registro de un tipo marcado, tambien los que se creen despues, sale en la consulta de la otra app.
//  - Oficina (solo Owner): marcar/desmarcar tipos.
//  - API publica: la otra app PIDE los registros (POST /collegamenti/pubblico/:id/registri). Gamonal no empuja nada, y lo que se desmarca deja de salir en la
//    siguiente consulta. Salen datos operativos: nunca importes, kilometros facturables ni documentos. Los textos libres (descripcion, notas y texto original del
//    pedido) van tal como estan escritos, menos las cifras de dinero; pueden nombrar contactos de la entrega.
//  - Fotos (bolla y entrega) de un registro compartido: POST /collegamenti/pubblico/:id/registri/:registroId/foto, con enlaces firmados que caducan.

export const MAX_PAGINA_REMOTA = 200;
export const MAX_FOTO = 100;
export const FOTO_URL_SEGUNDOS = 900;
export const LIMITES_TEXTO = { descrizione: 1000, merce: 300, note: 1000, customer: 150, testoOrigine: 5000, urgenza: 40, applicazione: 100, dimensioni: 100, fermata: 150, indirizzo: 300 };
const MAX_FERMATE = 30;
const MAX_NUMERO = 100000;

const TIPOS_FOTO = ["BOLLA", "FOTO_ENTREGA"];
const EXTENSION_FOTO = /\.(webp|jpe?g|pdf)$/i;

// Las mismas fotos para "numFoto" y para /foto: bolla y entrega, en un formato que la otra app puede mostrar.
const fotosDe = (files) => (files ?? []).filter((f) => TIPOS_FOTO.includes(f.tipoArchivo) && EXTENSION_FOTO.test(f.archivoKey)).slice(0, MAX_FOTO);

// Los textos libres no deben llevar dinero: se quitan las lineas que hablan de pagos o precios y las cifras con moneda que queden.
const LINEA_DE_DINERO = /\b(pagat[oaie]|pagad[oa]s?|pagare|pagar|prezzo|precio|importo|importe|tariffa|tarifa|compenso|fattur\w*|factur\w*|contanti|efectivo)\b/i;
const CIFRA_CON_MONEDA = /(?:€|\bEUR\b)\s*\d[\d.,]*|\d[\d.,]*\s*(?:€|EUR\b(?![-\s]*pal)|euros?\b(?![-\s]*pal))/gi;
export const sinImportes = (texto) =>
  String(texto ?? "")
    .split(/\r?\n/)
    .filter((linea) => !LINEA_DE_DINERO.test(linea))
    .map((linea) => linea.replace(CIFRA_CON_MONEDA, "").replace(/€/g, "").trimEnd())
    .join("\n")
    .trim();

// Numero positivo y finito dentro del tope; 0, vacio o invalido = sin dato (la otra app tampoco los toma).
const numeroOpcional = (valor, { entero = false } = {}) => {
  const n = Number(valor);
  if (valor == null || !Number.isFinite(n) || n <= 0 || n > MAX_NUMERO) return null;
  return entero ? Math.round(n) : Math.round(n * 100) / 100;
};

// Las paradas como las ve la oficina. Gamonal solo guarda la direccion de cada parada: el nombre del destino (el "Destino" del servicio) va en la ultima.
const fermateDe = (r) => {
  const paradas = (r.stops ?? []).filter((s) => s.direccion?.trim()).slice(0, MAX_FERMATE);
  return paradas.map((s, i) => {
    const indirizzo = recorta(s.direccion.trim(), LIMITES_TEXTO.indirizzo);
    const nombre = i === paradas.length - 1 ? String(r.destinazione ?? "").trim() : "";
    return {
      magazzino: null,
      destinazione: nombre && nombre !== indirizzo ? recorta(nombre, LIMITES_TEXTO.fermata) : null,
      indirizzo,
    };
  });
};

const textoLibre = (valor, max) => recorta(sinImportes(valor), max);

const mercanciaDe = (r) =>
  [r.merceBultos != null ? `${r.merceBultos} colli` : null, r.mercePesoKg != null ? `${r.mercePesoKg} kg` : null, r.merceDimensiones || null].filter(Boolean).join(" · ");

// El cliente final del envio. La ficha del servicio suele serlo; si es un comodin ("AB", "Por completar") o la empresa de una app conectada, vale lo que se
// escribio en el pedido.
const FICHA_COMODIN = /^(ab|ab service|por completar)?$/i;
const clienteFinalDe = (r) => {
  const ficha = r.client?.nombre?.trim() ?? "";
  if (!FICHA_COMODIN.test(ficha) && !r.client?.collegamento) return ficha;
  const escrito = r.solicitud?.cliente?.trim() ?? "";
  return escrito && escrito !== SIN_CLIENTE_NOMBRE && escrito !== r.solicitud?.collegamento?.remotoNome ? escrito : "";
};

// El texto original con el que llego el pedido, solo cuando se sabe que lo es: la lectura guardada del texto (Extra Piazza), el texto que pego el cliente, o
// una descripcion de varias lineas que contiene su propio Shipment / Order (asi se crean los de DHL y AB Service desde un texto).
const textoOrigenDe = (r, textoLectura) => {
  if (textoLectura) return textoLectura;
  const s = r.solicitud;
  if (s?.collegamentoId) return "";
  if (s?.descripcion && (s.shipment || s.orderNumero)) return s.descripcion;
  const d = r.descripcion ?? "";
  const numeros = [r.shipment, r.orderNumero].filter(Boolean);
  return d.split(/\r?\n/).filter((l) => l.trim()).length >= 3 && numeros.some((n) => d.includes(n)) ? d : "";
};

// Puntos de recojo que la app guarda con un nombre corto: a la otra app se le manda una direccion que su mapa pueda ubicar.
const DIRECCION_DHL_ROMA = WORK_PLACES.find((p) => p.nombre === "Lugar de espera Roma").direccion;
const direccionDeRecojo = (punto) => {
  if (!punto) return "";
  const nombre = String(punto.direccion ?? "").trim();
  if (/^dhl milano$/i.test(nombre)) return DEPOT_ORIGIN.direccion;
  if (nombre === SALIDA_DHL_ROMA.direccion) return DIRECCION_DHL_ROMA;
  // Sin direccion conocida (AB Service): van las coordenadas.
  if (/^(ab service|salida)$/i.test(nombre) && punto.lat != null && punto.lng != null) return `${punto.lat.toFixed(6)}, ${punto.lng.toFixed(6)}`;
  return nombre;
};

// Punto de recojo: el que trae el pedido, el declarado en el servicio (salida o deposito de su tipo) o, si recoge en la primera parada, esa parada
// (solo con dos o mas: con una sola es la entrega).
const ritiroDe = (r) => {
  if (r.solicitud?.ritiro?.trim()) return r.solicitud.ritiro.trim();
  const declarado = recojoDeclarado(r);
  if (declarado) return direccionDeRecojo(declarado);
  return (r.stops?.length ?? 0) > 1 ? (primeraParada(r.stops)?.direccion ?? r.stops[0].direccion) : "";
};

// "2026-12" -> [inicio, fin) del mes en hora de Roma (el mismo mes que usa Registros).
export const rangoMes = (mese) => {
  const [anio, mes] = mese.split("-").map(Number);
  const sig = mes === 12 ? `${anio + 1}-01` : `${anio}-${String(mes + 1).padStart(2, "0")}`;
  return { gte: romeLocalToDate(`${mese}-01`, "00:00"), lt: romeLocalToDate(`${sig}-01`, "00:00") };
};

const nombreChofer = (d) => (d && d.correoElectronico !== SIN_ASIGNAR_CORREO ? `${d.nombre} ${d.apellido}`.trim() : "");

// ---- Oficina ----

// Marca los tipos de servicio que la app puede ver (reemplaza la lista anterior; [] = ninguno). Devuelve las areas guardadas.
export const impostaAree = async (id, areas) => {
  const riga = await prisma.collegamento.findUnique({ where: { id }, select: { id: true, stato: true } });
  if (!riga) throw new AppError("Collegamento non trovato", 404);
  if (riga.stato !== "ATTIVO") throw new AppError("Il collegamento non è attivo", 409);
  const uniche = [...new Set(areas)];
  await prisma.collegamento.update({ where: { id }, data: { areasCondivise: uniche } });
  return uniche;
};

// ---- API publica ----

// Un registro tal como lo ve la otra app. Solo datos operativos (ver la nota de arriba). da = { recordRemotoId, ritiro } si el servicio llego por ESTA conexion.
export const aRegistroCondiviso = (r, { da = null, textoLectura = "", visibles } = {}) => {
  const autista = nombreChofer(r.driver);
  // Solo los vehiculos marcados para esta conexion.
  const targa = targaParaCliente(r.vehicle, visibles) ?? "";
  const ritiro = recorta(da?.ritiro || ritiroDe(r), LIMITES_VIVO.ritiro);
  const customer = recorta(clienteFinalDe(r), LIMITES_TEXTO.customer);
  const descrizione = textoLibre(r.descripcion, LIMITES_TEXTO.descrizione);
  const merce = textoLibre(mercanciaDe(r), LIMITES_TEXTO.merce);
  const note = textoLibre(r.comentarios, LIMITES_TEXTO.note);
  const testoOrigine = textoLibre(textoOrigenDe(r, textoLectura), LIMITES_TEXTO.testoOrigine);
  const km = numeroOpcional(r.kilometros);
  const urgenza = r.tipoPedido ? recorta(r.tipoPedido, LIMITES_TEXTO.urgenza) : "";
  const applicazione = r.aplicativo ? recorta(String(r.aplicativo).replace(/_/g, " "), LIMITES_TEXTO.applicazione) : "";
  const dataRitiro = r.fechaRetiro ? r.fechaRetiro.toISOString() : null;
  const pesoKg = numeroOpcional(r.mercePesoKg);
  const dimensioni = r.merceDimensiones?.trim() ? recorta(r.merceDimensiones.trim(), LIMITES_TEXTO.dimensioni) : "";
  const colli = numeroOpcional(r.merceBultos, { entero: true });
  const fermate = fermateDe(r);
  const foto = fotosDe(r.files);
  const numFotoRitiro = foto.filter((f) => f.tipoArchivo === "BOLLA").length;
  const cliente = r.client?.nombre ? recorta(r.client.nombre, LIMITES_VIVO.cliente) : "";
  const tappe = (r.stops ?? []).map((s) => recorta(s.direccion, LIMITES_VIVO.destino)).filter(Boolean).slice(0, 30);
  const ciudad = r.ciudad ? recorta(r.ciudad, 100) : "";
  const pais = r.pais ? recorta(r.pais, 5) : "";
  const shipment = r.shipment ? recorta(r.shipment, 100) : "";
  const orderNumero = r.orderNumero ? recorta(r.orderNumero, 100) : "";
  return {
    id: recorta(r.id, LIMITES_VIVO.id),
    codigo: recorta(r.codigo, LIMITES_VIVO.codigo),
    estado: r.estado,
    fechaServicio: r.fechaServicio.toISOString(),
    // Sin hora acordada ("etaPendiente") no se manda una hora inventada.
    eta: r.etaPendiente ? null : r.eta.toISOString(),
    destino: recorta(r.destinazione, LIMITES_VIVO.destino),
    ...(ritiro ? { ritiro } : {}),
    ...(tappe.length ? { tappe } : {}),
    ...(ciudad ? { ciudad } : {}),
    ...(pais ? { pais } : {}),
    ...(cliente ? { cliente } : {}),
    ...(autista ? { autista: recorta(autista, LIMITES_VIVO.autista) } : {}),
    ...(targa ? { targa: recorta(targa, LIMITES_VIVO.targa) } : {}),
    area: recorta(AREA_LABELS[recordAreaKey(r)], LIMITES_VIVO.area),
    ...(shipment ? { shipment } : {}),
    ...(orderNumero ? { orderNumero } : {}),
    ...(da ? { daPiazza: recorta(da.recordRemotoId, LIMITES_VIVO.id) } : {}),
    ...(customer ? { customer } : {}),
    ...(descrizione ? { descrizione } : {}),
    ...(merce ? { merce } : {}),
    ...(note ? { note } : {}),
    ...(testoOrigine ? { testoOrigine } : {}),
    ...(km ? { km } : {}),
    ...(urgenza ? { urgenza } : {}),
    ...(applicazione ? { applicazione } : {}),
    dataRitiro,
    ...(pesoKg ? { pesoKg } : {}),
    ...(dimensioni ? { dimensioni } : {}),
    ...(colli ? { colli } : {}),
    ...(fermate.length ? { fermate } : {}),
    numFoto: foto.length,
    numFotoRitiro,
    numFotoConsegna: foto.length - numFotoRitiro,
    aggiornatoAt: r.updatedAt.toISOString(),
  };
};

const SELECT_REMOTO = {
  id: true,
  codigo: true,
  estado: true,
  fechaServicio: true,
  eta: true,
  etaPendiente: true,
  destinazione: true,
  ciudad: true,
  pais: true,
  shipment: true,
  orderNumero: true,
  spedizzione: true,
  extrasPiazzaZona: true,
  updatedAt: true,
  descripcion: true,
  comentarios: true,
  kilometros: true,
  tipoPedido: true,
  aplicativo: true,
  fechaRetiro: true,
  mercePesoKg: true,
  merceDimensiones: true,
  merceBultos: true,
  salidaDireccion: true,
  salidaLat: true,
  salidaLng: true,
  client: { select: { nombre: true, collegamento: { select: { id: true } } } },
  solicitud: {
    select: {
      cliente: true,
      ritiro: true,
      descripcion: true,
      shipment: true,
      orderNumero: true,
      collegamentoId: true,
      recordRemotoId: true,
      collegamento: { select: { remotoNome: true } },
    },
  },
  files: { where: { tipoArchivo: { in: TIPOS_FOTO } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { tipoArchivo: true, archivoKey: true } },
  driver: { select: { nombre: true, apellido: true, correoElectronico: true } },
  vehicle: { select: { targa: true } },
  stops: { orderBy: { orden: "asc" }, select: { orden: true, direccion: true, lat: true, lng: true } },
  ...MARCA_DE_PASE,
};
// Lo que se toma de quien lleva ahora un paquete pasado entre choferes.
const DEL_ULTIMO_TRAMO = { updatedAt: true, files: SELECT_REMOTO.files, driver: SELECT_REMOTO.driver, vehicle: SELECT_REMOTO.vehicle };

// Los filtros de permisos son los mismos para la lista y para las fotos.
const soloCompartidos = (riga) => {
  if (riga.stato !== "ATTIVO" || riga.ruolo !== "CLIENTE") throw new AppError("Il collegamento non è attivo", 409);
  // Sin ningun tipo marcado no sale nada (recordAreaWhere con lista vacia no deja pasar ningun registro).
  return recordAreaWhere({ cargo: "ADMIN", areasPermitidas: riga.areasCondivise ?? [] });
};

// Texto original de los Extra Piazza leidos desde un texto (lo guarda el lector al confirmar el servicio).
const textosDeLectura = async (filas) => {
  const ids = filas.filter((r) => r.spedizzione === "EXTRA_PIAZZA" || r.spedizzione === null).map((r) => r.id);
  if (!ids.length) return new Map();
  const lecturas = await prisma.lecturaComprobante.findMany({
    where: { tipo: TIPO_TEXTO_EXTRA, confirmadoAt: { not: null }, textoOcr: { not: null }, OR: ids.map((id) => ({ final: { path: ["recordId"], equals: id } })) },
    select: { textoOcr: true, final: true },
  });
  return new Map(lecturas.map((l) => [l.final?.recordId, l.textoOcr]));
};

// Los registros de los tipos marcados para ESTA conexion, del mas nuevo al mas viejo, en paginas: { registri, nextCursor } (nextCursor null = no hay mas).
export const registriCondivisi = async (riga, { mese, cursor, limite = 100 } = {}) => {
  const permisos = soloCompartidos(riga);
  const tope = Math.min(limite, MAX_PAGINA_REMOTA);
  const filas = await prisma.record.findMany({
    where: { ...permisos, ...SIN_TRAMOS_DE_PASE, ...(mese ? { fechaServicio: rangoMes(mese) } : {}) },
    orderBy: [{ fechaServicio: "desc" }, { id: "desc" }],
    take: tope + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: SELECT_REMOTO,
  });
  const pagina = filas.slice(0, tope);
  const textos = await textosDeLectura(pagina);
  const visibles = await targasVisiblesDe(riga.vehiculosCondivisos);
  const registri = [];
  for (const r of await aVistaCliente(pagina, DEL_ULTIMO_TRAMO)) {
    try {
      // Solo los que llegaron por ESTA conexion llevan el id del servicio en la otra app (y su ritiro).
      const s = r.solicitud;
      const da = s?.collegamentoId === riga.id && s.recordRemotoId ? { recordRemotoId: s.recordRemotoId, ritiro: s.ritiro } : null;
      registri.push(aRegistroCondiviso(r, { da, textoLectura: textos.get(r.id), visibles }));
    } catch (err) {
      // Un registro con datos raros no tira a los demas.
      console.error("[collegamenti] registro omitido en /registri:", err.message);
    }
  }
  return { registri, nextCursor: filas.length > tope ? pagina[pagina.length - 1].id : null };
};

// Fotos de un registro compartido, con enlaces firmados de R2 (no se guardan ni se escriben en los logs). 404 tambien si el tipo no esta compartido.
export const fotoDelRegistro = async (riga, registroId, { firma = getSignedUrlForKey } = {}) => {
  const permisos = soloCompartidos(riga);
  const archivos = { where: { tipoArchivo: { in: TIPOS_FOTO } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, tipoArchivo: true, archivoKey: true, createdAt: true } };
  const encontrado = await prisma.record.findFirst({
    where: { id: registroId, ...permisos },
    select: { id: true, estado: true, files: archivos, ...MARCA_DE_PASE },
  });
  if (!encontrado) throw new AppError("Registro non trovato", 404);
  const [registro] = await aVistaCliente([encontrado], { files: archivos });
  const foto = await Promise.all(
    fotosDe(registro.files).map(async (f) => ({
      id: f.id,
      tipo: f.tipoArchivo,
      url: await firma(f.archivoKey, FOTO_URL_SEGUNDOS),
      esPdf: /\.pdf$/i.test(f.archivoKey),
      creatoAt: f.createdAt.toISOString(),
    }))
  );
  return { foto };
};
