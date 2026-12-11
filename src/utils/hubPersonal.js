// Personal interno (choferes y oficina): GMNL Logistic es la fuente principal. Funciones puras: se prueban sin base de datos ni red.
// Lo enciende un admin en GMNL ("Que mande GMNL"); el hub lo dice en `manda` de GET /api/v1/apps/trasporti/trabajadores?completo=1.
//  - Se enlaza por hubId; la primera vez, por el id de aqui que GMNL guardo en la carga inicial (idExterno) o por correo.
//  - GMNL manda en: nombre, apellido, celular, correo, fecha de nacimiento, direccion, si esta activo, contrasena inicial, documentos y foto.
//  - Aqui se queda lo operativo: cargo, area, grupo, nivel, vehiculo asignado, pagos, permisos, contacto de emergencia.
//  - Nunca se borra a nadie: quien ya no esta en GMNL para Express (o esta inactivo alla) queda INACTIVO aqui y sus servicios,
//    km, multas y pagos siguen contando. Freno: si de una vez habria que desactivar demasiados, no se desactiva ninguno.
//  - Cuentas nuevas: solo para quien en GMNL tiene acceso a Express, correo y contrasena creada en GMNL (GMNL manda solo el hash bcrypt).
//  - Los usuarios Cliente y la cuenta interna "Sin asignar" no se tocan nunca.

const txt = (v) => (typeof v === "string" ? v.trim() : "");
const norm = (v) => txt(v).toLowerCase();
const dia = (v) => {
  if (!v) return null;
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const fecha = (d) => new Date(`${d}T00:00:00.000Z`);
export const FECHA_NACIMIENTO_RELLENO = "2000-01-01"; // la ficha de usuario exige una fecha; sin dato se usa esta (como en los clientes)
const BCRYPT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

// Documentos: tipo en GMNL <-> tipo aqui.
export const DOC_HUB_A_AQUI = {
  carta_identita: "CARTA_IDENTITA", codice_fiscale: "CODICE_FISCALE", tessera_sanitaria: "TESSERA_SANITARIA", permesso_soggiorno: "SOGGIORNO",
  pasaporte: "PASSAPORTO", patente: "PATENTE", patente_traduccion: "TRADUZIONE_PATENTE", contratto: "CONTRATO", unilav: "UNILAV",
  permesso_trasporto: "PERMESSO_TRASPORTO", tredicesima: "TREDICESIMA_QUATTORDICESIMA", responsive: "RESPONSIVAS", otro: "OTRO_DOCUMENTO",
};
export const DOC_AQUI_A_HUB = Object.fromEntries(Object.entries(DOC_HUB_A_AQUI).map(([h, a]) => [a, h]));

// Quien es "personal interno" (lo que manda GMNL).
export const esPersonalInterno = (u, sinAsignarCorreo) => u.cargo !== "CLIENTE" && norm(u.correoElectronico) !== norm(sinAsignarCorreo);

// users: personal interno de aqui { id, nombre, apellido, numeroCelular, correoElectronico, fechaNacimiento, direccion, estado, hubId, hubClaveVersion }
// hub: trabajadores[] de la respuesta completa. todosLosCorreos: correos de TODAS las cuentas (clientes incluidos), para no repetir uno.
export function planPersonal(users, hub, { todosLosCorreos = [], maxDesactivar } = {}) {
  const crear = [];
  const actualizar = [];
  const desactivar = [];
  const omitidos = [];
  const porHubId = new Map(users.filter((u) => u.hubId != null).map((u) => [Number(u.hubId), u]));
  const porId = new Map(users.map((u) => [u.id, u]));
  const porCorreo = new Map(users.filter((u) => u.hubId == null).map((u) => [norm(u.correoElectronico), u]));
  const correosUsados = new Map(todosLosCorreos.map((c) => [norm(c.correoElectronico), c.id]));
  const usados = new Set();
  const vistos = new Set();

  for (const h of hub ?? []) {
    const hubId = Number(h.id);
    if (!Number.isInteger(hubId) || vistos.has(hubId)) continue;
    vistos.add(hubId);
    const nombreHub = [txt(h.nombre), txt(h.apellidos)].filter(Boolean).join(" ");
    let u = porHubId.get(hubId);
    if (!u && h.idExterno) {
      const x = porId.get(String(h.idExterno));
      if (x && (x.hubId == null || Number(x.hubId) === hubId)) u = x;
    }
    if (!u && norm(h.email)) u = porCorreo.get(norm(h.email));
    if (u && usados.has(u.id)) { omitidos.push({ hubId, nombre: nombreHub, motivo: "dos personas de GMNL apuntan a la misma cuenta de aqui" }); continue; }
    const activo = h.activo !== false;
    const clave = h.clave && Number.isInteger(Number(h.clave.version)) && BCRYPT.test(txt(h.clave.hash)) ? { version: Number(h.clave.version), hash: txt(h.clave.hash) } : null;

    if (!u) {
      if (!activo) continue;
      const email = norm(h.email);
      if (!email) { omitidos.push({ hubId, nombre: nombreHub, motivo: "sin correo en GMNL: no se puede crear su cuenta" }); continue; }
      if (correosUsados.has(email)) { omitidos.push({ hubId, nombre: nombreHub, motivo: "ese correo ya lo usa otra cuenta de aqui (cliente o no enlazable)" }); continue; }
      if (!clave) { omitidos.push({ hubId, nombre: nombreHub, motivo: "sin contrasena: creala en GMNL (ficha > Apps > Dar acceso a Express)" }); continue; }
      const fn = dia(h.fechaNacimiento) ?? FECHA_NACIMIENTO_RELLENO;
      crear.push({
        hubId, nombre: nombreHub,
        data: {
          hubId, hubClaveVersion: clave.version, password: clave.hash,
          nombre: txt(h.nombre) || "Sin nombre", apellido: txt(h.apellidos), correoElectronico: email, numeroCelular: txt(h.telefono),
          fechaNacimiento: fecha(fn), direccion: txt(h.direccion) || null, estado: "ACTIVO", cargo: "CHOFER", area: "SIN_ASIGNAR",
        },
      });
      correosUsados.set(email, `nuevo-${hubId}`);
      continue;
    }

    usados.add(u.id);
    const data = {};
    if (u.hubId == null || Number(u.hubId) !== hubId) data.hubId = hubId;
    if (txt(h.nombre) && txt(h.nombre) !== u.nombre) data.nombre = txt(h.nombre);
    if (txt(h.apellidos) && txt(h.apellidos) !== u.apellido) data.apellido = txt(h.apellidos);
    if (txt(h.telefono) && txt(h.telefono) !== txt(u.numeroCelular)) data.numeroCelular = txt(h.telefono);
    const email = norm(h.email);
    if (email && email !== norm(u.correoElectronico)) {
      const otro = correosUsados.get(email);
      if (otro && otro !== u.id) omitidos.push({ hubId, nombre: nombreHub, motivo: `el correo nuevo (${email}) ya lo usa otra cuenta: no se cambia` });
      else { data.correoElectronico = email; correosUsados.set(email, u.id); }
    }
    const fn = dia(h.fechaNacimiento);
    if (fn && fn !== dia(u.fechaNacimiento)) data.fechaNacimiento = fecha(fn);
    if (txt(h.direccion) && txt(h.direccion) !== txt(u.direccion)) data.direccion = txt(h.direccion);
    if (clave && clave.version > Number(u.hubClaveVersion ?? 0)) Object.assign(data, { password: clave.hash, hubClaveVersion: clave.version, passwordChangedAt: "ahora" });
    if (!activo) {
      if (u.estado !== "INACTIVO") desactivar.push({ id: u.id, nombre: `${u.nombre} ${u.apellido}`.trim(), motivo: "inactivo o sin acceso a Express en GMNL" });
    } else if (u.estado !== "ACTIVO") {
      data.estado = "ACTIVO";
    }
    if (Object.keys(data).length) actualizar.push({ id: u.id, nombre: `${u.nombre} ${u.apellido}`.trim(), data, campos: Object.keys(data).filter((k) => k !== "password") });
  }

  const soloAqui = [];
  for (const u of users) {
    if (usados.has(u.id)) continue;
    if (u.hubId != null) {
      if (u.estado !== "INACTIVO") desactivar.push({ id: u.id, nombre: `${u.nombre} ${u.apellido}`.trim(), motivo: "ya no esta en GMNL" });
    } else if (u.estado === "ACTIVO") {
      soloAqui.push({ id: u.id, nombre: `${u.nombre} ${u.apellido}`.trim() });
    }
  }

  const enlazados = users.filter((u) => u.hubId != null).length;
  const tope = maxDesactivar ?? Math.max(3, Math.ceil(enlazados * 0.25));
  const frenado = desactivar.length > 0 && ((hub ?? []).length === 0 || desactivar.length > tope);
  return { crear, actualizar, desactivar: frenado ? [] : desactivar, omitidos, soloAqui, desactivarFrenado: frenado ? { pendientes: desactivar, tope } : null };
}

// Con GMNL mandando, estos datos de una cuenta enlazada (hubId) solo se cambian alli. Devuelve los que el pedido cambiaria.
export const CAMPOS_PERSONAL_HUB = ["nombre", "apellido", "numeroCelular", "correoElectronico", "fechaNacimiento", "direccion", "estado", "password"];
export function camposPersonalCambiados(user, data) {
  return CAMPOS_PERSONAL_HUB.filter((c) => {
    if (data?.[c] === undefined) return false;
    if (c === "password") return true;
    if (c === "fechaNacimiento") return dia(data[c]) !== dia(user[c]);
    if (c === "correoElectronico") return norm(data[c]) !== norm(user[c]);
    return txt(String(data[c] ?? "")) !== txt(String(user[c] ?? ""));
  });
}

// ---------------------------------------------------------------------------------------------------------------------------
// Documentos y foto de cada persona. El hub da la firma (md5) de cada archivo; se baja solo si cambia. La firma queda en la key
// ("documentos/<usuario>/<TIPO>-gmnl-<firma>.pdf"). Si GMNL no tiene un documento, el de aqui se queda (nunca se borra por faltar alla).
export const MAX_DOC_PERSONA_BYTES = 5 * 1024 * 1024;
const EXT = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export const extDe = (mime) => EXT[norm(mime)] ?? null;
export const firmaDeKey = (key) => /-gmnl-([a-f0-9]{32})\.[a-z]+$/.exec(txt(key))?.[1] ?? null;
export const claveDocPersona = (usuarioId, tipo, firma, mime) => `documentos/${usuarioId}/${tipo}-gmnl-${firma}.${extDe(mime)}`;
export const claveFotoPersona = (usuarioId, firma, mime) => `avatars/${usuarioId}/avatar-gmnl-${firma}.${extDe(mime)}`;

// users: enlazados { id, hubId, estado, imagenPerfilKey, documentos: [{ id, tipoDocumento, archivoKey, fechaScadenza, updatedAt }] }; hub: trabajadores[]
export function planDocsPersonal(users, hub) {
  const porHubId = new Map(users.filter((u) => u.hubId != null).map((u) => [Number(u.hubId), u]));
  const descargar = [];
  const fechas = [];
  const omitidos = [];
  for (const h of hub ?? []) {
    const u = porHubId.get(Number(h.id));
    if (!u || h.activo === false) continue;
    for (const [tipoHub, doc] of Object.entries(h.documentos ?? {})) {
      const tipo = DOC_HUB_A_AQUI[tipoHub];
      if (!tipo || !doc) continue;
      const firma = norm(doc.firma);
      if (!/^[a-f0-9]{32}$/.test(firma) || !extDe(doc.mime)) { omitidos.push({ usuarioId: u.id, documento: tipoHub, motivo: "firma o tipo de archivo no valido" }); continue; }
      if (Number(doc.bytes) > MAX_DOC_PERSONA_BYTES * 1.4) { omitidos.push({ usuarioId: u.id, documento: tipoHub, motivo: "archivo demasiado grande" }); continue; }
      // El de aqui de ese tipo: el mas reciente.
      const local = (u.documentos ?? []).filter((d) => d.tipoDocumento === tipo).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0] ?? null;
      const vence = dia(doc.vence);
      if (local && firmaDeKey(local.archivoKey) === firma) {
        if (vence !== dia(local.fechaScadenza)) fechas.push({ documentoId: local.id, fechaScadenza: vence ? fecha(vence) : null });
        continue;
      }
      descargar.push({ usuarioId: u.id, hubId: Number(h.id), tipoHub, tipo, firma, mime: norm(doc.mime), vence, documentoId: local?.id ?? null, keyAnterior: local?.archivoKey ?? null });
    }
    const f = h.foto;
    if (f) {
      const firma = norm(f.firma);
      if (/^[a-f0-9]{32}$/.test(firma) && extDe(f.mime) && firmaDeKey(u.imagenPerfilKey) !== firma) {
        descargar.push({ usuarioId: u.id, hubId: Number(h.id), tipoHub: "foto", tipo: null, firma, mime: norm(f.mime), vence: null, documentoId: null, keyAnterior: u.imagenPerfilKey ?? null });
      }
    }
  }
  return { descargar, fechas, omitidos };
}

// Carga inicial (aqui -> GMNL, una sola vez antes de que mande GMNL): los datos de cada persona activa.
export const personaParaHub = (u) => ({
  externoId: u.id, nombre: u.nombre, apellido: u.apellido || null, email: u.correoElectronico, telefono: u.numeroCelular || null,
  fechaNacimiento: dia(u.fechaNacimiento), direccion: u.direccion || null, cargo: u.cargo,
});

// De cada tipo, el documento mas reciente (el que se manda a GMNL si alla falta).
export function docsParaHub(documentos) {
  const por = new Map();
  for (const d of documentos ?? []) {
    const tipoHub = DOC_AQUI_A_HUB[d.tipoDocumento];
    if (!tipoHub) continue;
    const prev = por.get(tipoHub);
    if (!prev || String(d.updatedAt) > String(prev.updatedAt)) por.set(tipoHub, d);
  }
  return [...por.entries()].map(([tipoHub, d]) => ({ tipoHub, ...d }));
}
