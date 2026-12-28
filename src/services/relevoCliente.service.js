import { prisma } from "../config/prisma.js";

// Un paquete pasado entre choferes, visto por quien lo encargo (cliente y apps conectadas): es UN solo servicio, el original, que sigue
// "en consegna" hasta que entrega el ultimo chofer, aunque quien lo paso ya haya terminado su parte. La targa, el chofer, la llegada y las
// fotos son las de quien lo lleva. Solo cuenta para los traspasos con "desde donde" guardado (Record.traspasoDesde); los anteriores no cambian.

const ABIERTOS = ["IN_SOSPESO", "IN_CONSEGNA", "RITIRATO"];
const SIN_ENTREGA = ["ANNULLATO", "RISCHEDULATO"];

// Filtros para las listas: sin los tramos (se ven desde el original) y sin los originales que ya se pasaron.
export const SIN_TRAMOS_DE_PASE = { traspasoDesde: null };
export const SIN_PASADOS = { continuaciones: { none: { traspasoDesde: { not: null } } } };
// Para agregar al select de quien use aVistaCliente: dice si hace falta buscar el ultimo tramo.
export const MARCA_DE_PASE = { continuaciones: { select: { traspasoDesde: true } } };

const sePaso = (record) => Boolean(record?.continuaciones?.some((c) => c.traspasoDesde));

// Map(id del original -> ultimo tramo de su cadena). `select`: los campos del tramo que se necesitan.
const ultimosTramos = async (ids, select) => {
  const ultimos = new Map();
  let pendientes = new Map(ids.map((id) => [id, id]));
  while (pendientes.size) {
    const tramos = await prisma.record.findMany({
      where: { servicioOrigenId: { in: [...pendientes.keys()] }, traspasoDesde: { not: null } },
      select: { ...select, id: true, servicioOrigenId: true, estado: true },
    });
    const siguientes = new Map();
    for (const tramo of tramos) {
      const raiz = pendientes.get(tramo.servicioOrigenId);
      if (!raiz) continue;
      ultimos.set(raiz, tramo);
      siguientes.set(tramo.id, raiz);
    }
    pendientes = siguientes;
  }
  return ultimos;
};

const combinar = (original, ultimo) => {
  const vista = { ...original };
  if (!SIN_ENTREGA.includes(original.estado)) vista.estado = ABIERTOS.includes(ultimo.estado) ? "IN_CONSEGNA" : ultimo.estado;
  for (const campo of ["driver", "vehicle", "aceptacionChofer", "llegadaGpsAt"]) if (campo in ultimo) vista[campo] = ultimo[campo];
  if (ultimo.files) vista.files = [...(original.files ?? []), ...ultimo.files];
  if (ultimo.updatedAt && original.updatedAt) vista.updatedAt = ultimo.updatedAt > original.updatedAt ? ultimo.updatedAt : original.updatedAt;
  return vista;
};

// Las filas (originales, con MARCA_DE_PASE) como las tiene que ver el cliente. `select`: que tomar del ultimo tramo.
export const aVistaCliente = async (rows, select) => {
  const pasados = rows.filter(sePaso);
  if (!pasados.length) return rows;
  const ultimos = await ultimosTramos(pasados.map((r) => r.id), select);
  return rows.map((r) => (ultimos.has(r.id) ? combinar(r, ultimos.get(r.id)) : r));
};

// El original de un tramo (o el mismo id si no es un tramo de un pase).
export const originalDe = async (id) => {
  let actual = id;
  for (;;) {
    const record = await prisma.record.findUnique({ where: { id: actual }, select: { servicioOrigenId: true, traspasoDesde: true } });
    if (!record?.traspasoDesde || !record.servicioOrigenId) return actual;
    actual = record.servicioOrigenId;
  }
};

// Se borran los avisos de llegada y entrega ya mandados de un servicio que vuelve a estar en camino, para que salgan de nuevo.
export const reabrirAvisos = async (id) => {
  try {
    await prisma.avisoCliente.deleteMany({ where: { recordId: await originalDe(id), tipo: { in: ["LLEGADA", "ENTREGA"] } } });
  } catch (err) {
    console.error("[pase] no se pudieron reabrir los avisos:", err.message);
  }
};

// Filas de cualquier tramo (seguimiento en vivo, avisos): se quitan las que ya pasaron el paquete y cada tramo se presenta con el id y el
// codigo del original.
export const comoServicioOriginal = async (rows) => {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return rows;
  const tramos = (
    await prisma.record.findMany({
      where: { traspasoDesde: { not: null }, OR: [{ id: { in: ids } }, { servicioOrigenId: { in: ids } }] },
      select: { id: true, servicioOrigenId: true },
    })
  ).filter((t) => t.servicioOrigenId);
  if (!tramos.length) return rows;
  const pasados = new Set(tramos.map((t) => t.servicioOrigenId));
  const esTramo = new Set(tramos.map((t) => t.id));
  const vistas = await Promise.all(
    rows
      .filter((r) => !pasados.has(r.id))
      .map(async (r) => {
        if (!esTramo.has(r.id)) return r;
        const original = await prisma.record.findUnique({ where: { id: await originalDe(r.id) }, select: { id: true, codigo: true } });
        return original ? { ...r, id: original.id, codigo: original.codigo } : r;
      })
  );
  return vistas;
};
