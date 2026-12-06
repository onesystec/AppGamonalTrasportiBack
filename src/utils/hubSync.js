// Sincronizacion hub -> Trasporti (el hub manda). Funciones puras: se prueban sin base de datos ni red.
// Reglas: se enlaza por correo (personas) o targa (vehiculos), NUNCA se duplica ni se crea nada (faltan datos obligatorios como
// contrasena, fecha de nacimiento o area), y NUNCA se da de baja a nadie: que el hub no lo liste no significa que haya que borrarlo.

export const hubSyncEnabled = (flag, hubUrl, key) => flag === "1" && Boolean(String(hubUrl ?? "").trim() && String(key ?? "").trim());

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

// vehiculos: [{ id, targa, modelo }]; hubVehiculos: [{ targa, marca, modelo }]
export function planVehicles(vehiculos, hubVehiculos) {
  const porTarga = new Map(vehiculos.map((v) => [normTarga(v.targa), v]));
  const cambios = [];
  const sinVehiculo = [];
  for (const h of hubVehiculos ?? []) {
    const targa = normTarga(h.targa);
    if (!targa) continue;
    const v = porTarga.get(targa);
    if (!v) { sinVehiculo.push(targa); continue; }
    const modeloHub = txt(h.modelo);
    if (!modeloHub) continue;
    // Si el modelo de Trasporti ya contiene el del hub ("Fiat Ducato" vs "Ducato") se considera igual.
    if (norm(v.modelo).includes(norm(modeloHub))) continue;
    cambios.push({ id: v.id, data: { modelo: [txt(h.marca), modeloHub].filter(Boolean).join(" ") } });
  }
  return { cambios, sinVehiculo };
}
