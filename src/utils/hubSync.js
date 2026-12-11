import { TAGLIANDO_INTERVALO_KM } from "../config/vencimientos.js";

// Sincronizacion hub -> Trasporti (el hub manda). Funciones puras: se prueban sin base de datos ni red.
// Personas: se enlaza por correo, NUNCA se duplica ni se crea a nadie (faltan contrasena, fecha de nacimiento...) y nunca se da de baja.
// Vehiculos: GMNL Logistic es la fuente principal de la flota (ver planFlota mas abajo).

export const hubSyncEnabled = (flag, hubUrl, key) => flag === "1" && Boolean(String(hubUrl ?? "").trim() && String(key ?? "").trim());

// La flota se lee del hub (y se bloquea su edicion aqui) solo con HUB_SYNC=1, HUB_URL y la clave del hub.
export const flotaDesdeHub = (env) => hubSyncEnabled(env?.HUB_SYNC, env?.HUB_URL, env?.HUB_SYNC_KEY || env?.HUB_API_KEY);

export const hubAppUrl = (hubUrl, app, recurso) => `${String(hubUrl).trim().replace(/\/+$/, "")}/api/v1/apps/${app}/${recurso}`;

const txt = (v) => (typeof v === "string" ? v.trim() : "");
const norm = (v) => txt(v).toLowerCase();
export const normTarga = (v) => txt(v).replace(/\s+/g, "").toUpperCase();

// users: [{ id, nombre, apellido, numeroCelular, correoElectronico }]; hubWorkers: [{ nombre, apellidos, telefono, email }]
export function planWorkers(users, hubWorkers) {
  const porCorreo = new Map(users.map((u) => [norm(u.correoElectronico), u]));
  const cambios = [];
  const sinCuenta = [];
  const vistos = new Set();
  for (const w of hubWorkers ?? []) {
    const email = norm(w.email);
    if (!email) { sinCuenta.push({ motivo: "sin_email", nombre: txt(w.nombre) }); continue; }
    if (vistos.has(email)) continue; // dos filas del hub con el mismo correo: se aplica la primera
    vistos.add(email);
    const u = porCorreo.get(email);
    if (!u) { sinCuenta.push({ motivo: "sin_cuenta", email }); continue; }
    const data = {};
    if (txt(w.nombre) && txt(w.nombre) !== u.nombre) data.nombre = txt(w.nombre);
    if (txt(w.apellidos) && txt(w.apellidos) !== u.apellido) data.apellido = txt(w.apellidos);
    if (txt(w.telefono) && txt(w.telefono) !== txt(u.numeroCelular)) data.numeroCelular = txt(w.telefono);
    if (Object.keys(data).length) cambios.push({ id: u.id, data });
  }
  return { cambios, sinCuenta };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Flota: GMNL Logistic es la fuente principal. Cada vehiculo del hub con "Ver" para Trasporti tiene que existir aqui.
//  - Se enlaza por hubId (id del hub, no cambia aunque cambie la matricula) y, la primera vez, por matricula.
//  - El hub manda en: matricula, modelo (marca + modelo), estado, empresa, vencimientos de poliza y revision, combustible,
//    categoria de consumo y si esta de baja. Combustible y categoria: si el hub no tiene el dato, se deja el de aqui. Ojo: los dos
//    cambian el costo estimado de combustible de los servicios (tambien los pasados); en GMNL cada cambio queda registrado.
//  - Aqui se queda lo que usa la operacion: area, grupo, km, Area C, Mapa.
//  - Nunca se borra nada. Lo que el hub da de baja (o deja de mostrar a Trasporti) se ARCHIVA: sale de las listas, pero sus
//    servicios, km y costos siguen contando. Los vehiculos de aqui que nunca se enlazaron no se tocan: solo se informan.
//  - Freno: si de una vez habria que archivar demasiados, no se archiva ninguno (mejor revisar a mano).

const canonTexto = (v) => txt(v).toUpperCase().replace(/[^A-Z0-9]/g, "");
const dia = (v) => {
  if (!v) return null;
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const fecha = (d) => new Date(`${d}T00:00:00.000Z`);

export const placaPendiente = (h) => Boolean(h?.placaPendiente) || /^PEND-/i.test(txt(h?.targa));

// Estado del hub -> estado de aqui. null = no se cambia (por ejemplo "Otro estado").
export function estadoDesdeHub(estado) {
  switch (txt(estado)) {
    case "activo": case "prestamo": case "leasing": return "DISPONIBLE";
    case "en_mecanica": return "EN_MANTENIMIENTO";
    case "fuera_servicio": return "FUERA_DE_SERVICIO";
    default: return null;
  }
}

export function combustibleDesdeHub(v) {
  const n = norm(v);
  if (/(diesel|di[eé]sel|gasolio|gasoil)/.test(n)) return "DIESEL";
  if (/(benzin|gasolin|nafta|petrol)/.test(n)) return "BENZINA";
  return null;
}

// Categoria de consumo del hub ("h2_l2") -> la de aqui (H2_L2). Lo que no se reconoce = null (no se cambia).
const CATEGORIAS_HUB = { auto_furgoncino: "AUTO_FURGONCINO", h1_l1: "H1_L1", h2_l2: "H2_L2", casonato: "CASONATO" };
export const categoriaDesdeHub = (v) => CATEGORIAS_HUB[txt(v).toLowerCase()] ?? null;

export const empresaDesdeHub = (v) => (!txt(v) ? null : /piazza/i.test(txt(v)) ? "PIAZZA" : "GAMONAL");

export const nombreDesdeHub = (h) => [txt(h.marca), txt(h.modelo)].filter(Boolean).join(" ");

export const dadoDeBaja = (h) => h.activo === false || txt(h.estado) === "baja";


// Ficha del vehiculo que manda GMNL (solo lectura aqui). Si el hub es viejo y no trae "ficha", no se toca nada.
const textoONull = (v) => (txt(v) ? txt(v) : null);
const enteroONull = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 && v !== null && v !== "" ? Number(v) : null);
export function fichaDesdeHub(h) {
  if (!h?.ficha) return null;
  const f = h.ficha;
  const f2 = dia(f.fechaCompra);
  const bollo = dia(h.vencimientos?.bollo);
  const otro = dia(h.vencimientos?.otro);
  return {
    marca: textoONull(h.marca), tipo: textoONull(h.tipo), anio: enteroONull(h.anio),
    vin: textoONull(f.vin), codigo: textoONull(f.codigo), notas: textoONull(f.notas), estadoNota: textoONull(f.estadoNota),
    fechaCompra: f2 ? fecha(f2) : null, titular: textoONull(f.titular), companiaSeguro: textoONull(f.companiaSeguro), estadoCobertura: textoONull(f.estadoCobertura),
    bolloVence: bollo ? fecha(bollo) : null, otroDocVence: otro ? fecha(otro) : null,
  };
}
const CAMPOS_FICHA = ["marca", "tipo", "anio", "vin", "codigo", "notas", "estadoNota", "titular", "companiaSeguro", "estadoCobertura"];
const CAMPOS_FICHA_FECHA = ["fechaCompra", "bolloVence", "otroDocVence"];
export function cambiosDeFicha(v, ficha) {
  const data = {};
  if (!ficha) return data;
  for (const c of CAMPOS_FICHA) if ((ficha[c] ?? null) !== (v[c] ?? null)) data[c] = ficha[c];
  for (const c of CAMPOS_FICHA_FECHA) if ((dia(ficha[c]) ?? null) !== (dia(v[c]) ?? null)) data[c] = ficha[c];
  return data;
}

// Km de uso: GMNL manda el odometro y el proximo service. Solo es del vehiculo (Mecanica): los km de cada servicio no se tocan.
// Sin odometro en GMNL no se cambia nada. kmUltimoMantenimiento sale del proximo service (el tagliando es cada TAGLIANDO_INTERVALO_KM km).
// GMNL manda los km de este vehiculo solo si tiene odometro (sin odometro base alla, los km se siguen contando aqui).
export const kmDeGmnl = (h) => h?.km?.odometro != null && Number.isFinite(Number(h.km.odometro));
export function cambiosDeKm(v, km) {
  const data = {};
  if (!km) return data;
  const odo = Number(km.odometro);
  if (km.odometro != null && Number.isFinite(odo) && odo >= 0 && Math.round(Number(v.kmActual ?? -1) * 10) !== Math.round(odo * 10)) data.kmActual = odo;
  const prox = Number(km.proximoService);
  if (km.proximoService != null && Number.isFinite(prox) && prox > 0) {
    const ultimo = Math.max(0, prox - TAGLIANDO_INTERVALO_KM);
    if (Math.round(Number(v.kmUltimoMantenimiento ?? -1)) !== Math.round(ultimo)) data.kmUltimoMantenimiento = ultimo;
  }
  return data;
}

// locales: vehiculos de aqui (sin la ficha interna "Sin asignar"): { id, targa, modelo, combustible, categoria, poliza, rTecnica, estado, empresa, hubId, archivado }
// hub: respuesta de GET /api/v1/apps/trasporti/vehiculos?todos=1
export function planFlota(locales, hub, { maxArchivar } = {}) {
  const crear = [];
  const actualizar = [];
  const archivar = [];
  const omitidos = [];
  const porHubId = new Map(locales.filter((v) => v.hubId != null).map((v) => [Number(v.hubId), v]));
  const porTarga = new Map(locales.map((v) => [normTarga(v.targa), v]));
  const usados = new Set();
  const vistosHub = new Set();

  for (const h of hub ?? []) {
    const hubId = Number(h.id);
    if (!Number.isInteger(hubId) || vistosHub.has(hubId)) continue;
    vistosHub.add(hubId);
    const targa = normTarga(h.targa);
    const pendiente = placaPendiente(h);

    let v = porHubId.get(hubId);
    if (!v && targa && !pendiente) {
      const t = porTarga.get(targa);
      if (t && t.hubId != null && Number(t.hubId) !== hubId) { omitidos.push({ targa, motivo: "esa matricula ya esta enlazada con otro vehiculo del hub" }); continue; }
      v = t;
    }
    if (v && usados.has(v.id)) { omitidos.push({ targa, motivo: "dos vehiculos del hub apuntan al mismo de aqui" }); continue; }

    if (!v) {
      if (pendiente) { omitidos.push({ targa: txt(h.targa), motivo: "placa pendiente en el hub: se creara cuando tenga matricula" }); continue; }
      if (!targa || dadoDeBaja(h)) continue;
      crear.push({
        hubId, targa,
        data: {
          targa, hubId, modelo: nombreDesdeHub(h) || "Por completar", area: "SIN_ASIGNAR",
          estado: estadoDesdeHub(h.estado) ?? "DISPONIBLE", combustible: combustibleDesdeHub(h.combustible), categoria: categoriaDesdeHub(h.categoriaConsumo),
          empresa: empresaDesdeHub(h.empresa) ?? "GAMONAL",
          poliza: dia(h.vencimientos?.seguro) ? fecha(dia(h.vencimientos.seguro)) : null,
          rTecnica: dia(h.vencimientos?.revision) ? fecha(dia(h.vencimientos.revision)) : null,
          mostrarEnMapa: true,
          ...(fichaDesdeHub(h) ?? {}),
          ...cambiosDeKm({}, h.km),
          ...(kmDeGmnl(h) ? { kmGmnl: true } : {}),
        },
      });
      continue;
    }

    usados.add(v.id);
    const data = {};
    if (v.hubId == null || Number(v.hubId) !== hubId) data.hubId = hubId;
    if (targa && !pendiente && targa !== normTarga(v.targa)) {
      const otro = porTarga.get(targa);
      if (otro && otro.id !== v.id) omitidos.push({ targa, motivo: `la matricula nueva ya la tiene otro vehiculo de aqui (${normTarga(v.targa)} no se renombra)` });
      else data.targa = targa;
    }
    const nombre = nombreDesdeHub(h);
    // "Fiat Ducato Maxi" aqui y "FIAT DUCATO" en el hub: se considera igual (no se pierde el detalle de aqui).
    if (nombre && !canonTexto(v.modelo).includes(canonTexto(nombre))) data.modelo = nombre;
    const comb = combustibleDesdeHub(h.combustible);
    if (comb && comb !== v.combustible) data.combustible = comb;
    const cat = categoriaDesdeHub(h.categoriaConsumo);
    if (cat && cat !== v.categoria) data.categoria = cat;
    const seguro = dia(h.vencimientos?.seguro);
    if (seguro && seguro !== dia(v.poliza)) data.poliza = fecha(seguro);
    const revision = dia(h.vencimientos?.revision);
    if (revision && revision !== dia(v.rTecnica)) data.rTecnica = fecha(revision);
    const estado = estadoDesdeHub(h.estado);
    if (estado && estado !== v.estado) data.estado = estado;
    const empresa = empresaDesdeHub(h.empresa);
    if (empresa && empresa !== v.empresa) data.empresa = empresa;
    Object.assign(data, cambiosDeFicha(v, fichaDesdeHub(h)), cambiosDeKm(v, h.km));
    if ("km" in h && Boolean(v.kmGmnl) !== kmDeGmnl(h)) data.kmGmnl = kmDeGmnl(h);
    if (dadoDeBaja(h)) {
      if (!v.archivado) archivar.push({ id: v.id, targa: normTarga(v.targa), motivo: "dado de baja en GMNL" });
    } else if (v.archivado) {
      Object.assign(data, { archivado: false, mostrarEnMapa: true });
    }
    if (Object.keys(data).length) actualizar.push({ id: v.id, targa: normTarga(v.targa), data, campos: Object.keys(data) });
  }

  const soloAqui = [];
  for (const v of locales) {
    if (usados.has(v.id)) continue;
    if (v.hubId != null) {
      if (!v.archivado) archivar.push({ id: v.id, targa: normTarga(v.targa), motivo: "ya no esta en la flota de GMNL para Express" });
    } else if (!v.archivado) {
      soloAqui.push(normTarga(v.targa));
    }
  }

  // Freno: una lista vacia o un cambio masivo en el hub no puede vaciar la flota de aqui.
  const enlazados = locales.filter((v) => v.hubId != null).length;
  const tope = maxArchivar ?? Math.max(3, Math.ceil(enlazados * 0.25));
  const archivoFrenado = archivar.length > 0 && ((hub ?? []).length === 0 || archivar.length > tope);
  return {
    crear, actualizar, archivar: archivoFrenado ? [] : archivar, omitidos, soloAqui,
    archivoFrenado: archivoFrenado ? { pendientes: archivar, tope } : null,
  };
}

// Con la flota en GMNL, estos datos de un vehiculo enlazado (hubId) solo se cambian alli. Devuelve los que el pedido cambiaria.
// Combustible y categoria de consumo tambien los elige GMNL: aqui solo se ven (aunque esten vacios, se completan alli).
export const CAMPOS_DEL_HUB = ["targa", "modelo", "estado", "empresa", "poliza", "rTecnica", "combustible", "categoria", "kmActual", "kmUltimoMantenimiento"];
export function camposDelHubCambiados(vehiculo, data) {
  return CAMPOS_DEL_HUB.filter((c) => {
    if (data?.[c] === undefined) return false;
    if (c === "targa") return normTarga(data.targa) !== normTarga(vehiculo.targa);
    if (c === "poliza" || c === "rTecnica") return dia(data[c]) !== dia(vehiculo[c]);
    if (c === "kmActual" || c === "kmUltimoMantenimiento") return Boolean(vehiculo.kmGmnl) && Number(data[c]) !== Number(vehiculo[c]); // solo si GMNL manda sus km
    return txt(String(data[c] ?? "")) !== txt(String(vehiculo[c] ?? ""));
  });
}

// ---------------------------------------------------------------------------------------------------------------------------
// Documentos y foto: el Libretto y el Seguro de GMNL son el Libreto y la Assicurazione de aqui; el Bollo y "Otro documento" tienen su propio lugar y la foto es la imagen. El hub da una firma (md5) de cada archivo en
// vehiculos[].documentos y el archivo se baja aparte solo cuando la firma cambia. La firma queda en la key del archivo
// ("vehiculos/<id>/libreto-gmnl-<firma>.pdf"), asi se sabe que version se tiene sin guardar nada mas.
//  - Si GMNL no tiene el archivo, no se toca el de aqui (nunca se borra nada por faltar alla).
export const DOCS_DEL_HUB = [
  { hub: "libretto", sub: "libreto", campo: "libretoKey", ruta: "documentos/libretto" },
  { hub: "seguro", sub: "assicurazione", campo: "assicurazioneKey", ruta: "documentos/seguro" },
  { hub: "bollo", sub: "bollo", campo: "bolloKey", ruta: "documentos/bollo" },
  { hub: "otro", sub: "otro", campo: "otroDocKey", ruta: "documentos/otro" },
  { hub: "foto", sub: "imagen", campo: "imagenKey", ruta: "foto" },
];
export const MAX_DOC_BYTES = 5 * 1024 * 1024;
const EXT_DOC = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export const extDeDoc = (mime) => EXT_DOC[txt(mime).toLowerCase()] ?? null;

export const firmaDeKey = (key) => /-gmnl-([a-f0-9]{32})\.[a-z]+$/.exec(txt(key))?.[1] ?? null;
export const claveDocHub = (vehiculoId, sub, firma, mime) => `vehiculos/${vehiculoId}/${sub}-gmnl-${firma}.${extDeDoc(mime)}`;

// locales: { id, hubId, archivado, libretoKey, assicurazioneKey, bolloKey, otroDocKey, imagenKey }; hub: vehiculos[] con documentos { libretto, seguro, bollo, otro } y foto
export function planDocs(locales, hub) {
  const porHubId = new Map(locales.filter((v) => v.hubId != null).map((v) => [Number(v.hubId), v]));
  const descargar = [];
  const omitidos = [];
  for (const h of hub ?? []) {
    const v = porHubId.get(Number(h.id));
    if (!v || v.archivado) continue;
    for (const d of DOCS_DEL_HUB) {
      const doc = d.hub === "foto" ? h.foto : h.documentos?.[d.hub];
      if (!doc) continue; // GMNL no tiene el archivo: se queda el de aqui
      const firma = txt(doc.firma).toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(firma) || !extDeDoc(doc.mime)) { omitidos.push({ vehiculoId: v.id, documento: d.hub, motivo: "firma o tipo de archivo no valido" }); continue; }
      if (Number(doc.bytes) > MAX_DOC_BYTES * 1.4) { omitidos.push({ vehiculoId: v.id, documento: d.hub, motivo: "archivo demasiado grande" }); continue; }
      if (firmaDeKey(v[d.campo]) === firma) continue; // ya esta al dia
      descargar.push({ id: v.id, hubId: Number(h.id), documento: d.hub, ruta: d.ruta, sub: d.sub, campo: d.campo, firma, mime: txt(doc.mime).toLowerCase(), keyAnterior: v[d.campo] ?? null });
    }
  }
  return { descargar, omitidos };
}
