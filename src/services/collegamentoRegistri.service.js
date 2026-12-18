import { AREA_LABELS } from "../constants/areas.js";
import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_CORREO, SIN_ASIGNAR_TARGA } from "../constants/sinAsignar.js";
import { AppError } from "../utils/AppError.js";
import { recordAreaKey, recordAreaWhere } from "../utils/areaAccess.js";
import { romeLocalToDate } from "../utils/romeTime.js";
import { LIMITES_VIVO, recorta } from "./collegamentoVivo.service.js";

// Tipos de servicio (DHL Milano, Extras Piazza Roma, AB Service...) cuyos registros puede ver una app conectada (App Piazza). El Owner marca los TIPOS con casillas
// (Collegamento.areasCondivise); todo registro de un tipo marcado, tambien los que se creen despues, sale en la consulta de la otra app.
//  - Oficina (solo Owner): marcar/desmarcar tipos.
//  - API publica: la otra app PIDE los registros (POST /collegamenti/pubblico/:id/registri). Gamonal no empuja nada, y lo que se desmarca deja de salir en la
//    siguiente consulta. Solo salen datos operativos: nada de importes, kilometros facturables, documentos, telefonos ni datos personales.

export const MAX_PAGINA_REMOTA = 200;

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
export const aRegistroCondiviso = (r, { da = null } = {}) => {
  const autista = nombreChofer(r.driver);
  const targa = r.vehicle?.targa && r.vehicle.targa !== SIN_ASIGNAR_TARGA ? r.vehicle.targa : "";
  const ritiro = da?.ritiro ? recorta(da.ritiro, LIMITES_VIVO.ritiro) : "";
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
  client: { select: { nombre: true } },
  driver: { select: { nombre: true, apellido: true, correoElectronico: true } },
  vehicle: { select: { targa: true } },
  stops: { orderBy: { orden: "asc" }, select: { direccion: true } },
};

// Los registros de los tipos marcados para ESTA conexion, del mas nuevo al mas viejo, en paginas: { registri, nextCursor } (nextCursor null = no hay mas).
export const registriCondivisi = async (riga, { mese, cursor, limite = 100 } = {}) => {
  if (riga.stato !== "ATTIVO" || riga.ruolo !== "CLIENTE") throw new AppError("Il collegamento non è attivo", 409);
  const tope = Math.min(limite, MAX_PAGINA_REMOTA);
  // Sin ningun tipo marcado no sale nada (recordAreaWhere con lista vacia no deja pasar ningun registro).
  const filas = await prisma.record.findMany({
    where: { ...recordAreaWhere({ cargo: "ADMIN", areasPermitidas: riga.areasCondivise ?? [] }), ...(mese ? { fechaServicio: rangoMes(mese) } : {}) },
    orderBy: [{ fechaServicio: "desc" }, { id: "desc" }],
    take: tope + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: SELECT_REMOTO,
  });
  const pagina = filas.slice(0, tope);
  // De los que llegaron por ESTA conexion: el id del servicio en la otra app (y su ritiro). Los de otras conexiones no se marcan.
  const origen = pagina.length
    ? await prisma.solicitudServicio.findMany({
        where: { recordId: { in: pagina.map((r) => r.id) }, collegamentoId: riga.id, recordRemotoId: { not: null } },
        select: { recordId: true, recordRemotoId: true, ritiro: true },
      })
    : [];
  const porRecord = new Map(origen.map((o) => [o.recordId, o]));
  const registri = [];
  for (const r of pagina) {
    try {
      registri.push(aRegistroCondiviso(r, { da: porRecord.get(r.id) ?? null }));
    } catch (err) {
      // Un registro con datos raros no tira a los demas.
      console.error("[collegamenti] registro omitido en /registri:", err.message);
    }
  }
  return { registri, nextCursor: filas.length > tope ? pagina[pagina.length - 1].id : null };
};
