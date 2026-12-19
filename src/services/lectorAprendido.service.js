import { prisma } from "../config/prisma.js";
import { SIN_CLIENTE_NOMBRE } from "../constants/sinAsignar.js";
import { SOLICITUD_SERVICIOS } from "../constants/solicitudes.js";
import { clienteDelTexto } from "./servicioTexto.service.js";

// El lector de textos (DHL y AB Service) aprende SIN IA y sin costo de lo que la oficina ya cargo: de cada servicio guardado saca que cliente escribia el texto
// y que cliente quedo al final (y que ciudad), asi la proxima vez que llegue el mismo nombre se reconoce solo. Se recalcula cada pocos minutos.
const HISTORIAL = 1500;
const VIGENCIA_MS = 5 * 60 * 1000;
const cache = new Map();

const norm = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const calcular = async (spedizzione) => {
  const records = await prisma.record.findMany({
    where: { spedizzione },
    orderBy: { fechaServicio: "desc" },
    take: HISTORIAL,
    select: { descripcion: true, ciudad: true, client: { select: { id: true, nombre: true } } },
  });
  // Cuantas veces el nombre del texto termino en cada cliente: gana el que mas veces (el mas reciente desempata, porque se recorre de nuevo a viejo).
  const votos = new Map();
  const ciudades = new Map();
  for (const r of records) {
    if (r.ciudad?.trim()) ciudades.set(r.ciudad.trim(), (ciudades.get(r.ciudad.trim()) ?? 0) + 1);
    if (!r.client || r.client.nombre === SIN_CLIENTE_NOMBRE) continue;
    const escrito = norm(clienteDelTexto(r.descripcion));
    if (!escrito) continue;
    const porCliente = votos.get(escrito) ?? new Map();
    porCliente.set(r.client.id, (porCliente.get(r.client.id) ?? 0) + 1);
    votos.set(escrito, porCliente);
  }
  const clientes = new Map();
  for (const [escrito, porCliente] of votos) {
    const [id] = [...porCliente.entries()].sort((a, b) => b[1] - a[1])[0];
    clientes.set(escrito, id);
  }
  return { clientes, ciudades: [...ciudades.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c) };
};

// servicio: clave de SOLICITUD_SERVICIOS. Si algo falla devuelve null y el lector sigue con sus reglas de siempre.
export const aprendidoDe = async (servicio) => {
  const spedizzione = SOLICITUD_SERVICIOS[servicio]?.spedizzione;
  if (!spedizzione || servicio === "EXTRA_PIAZZA") return null;
  const guardado = cache.get(spedizzione);
  if (guardado && Date.now() - guardado.en < VIGENCIA_MS) return guardado.datos;
  try {
    const datos = await calcular(spedizzione);
    cache.set(spedizzione, { en: Date.now(), datos });
    return datos;
  } catch (err) {
    console.error(`[lector] No se pudo aprender del historial: ${err.message}`);
    return null;
  }
};
