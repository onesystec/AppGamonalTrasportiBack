import { CLIENTE_RETRASO_MAX_MIN } from "../constants/clientes.js";
import { prisma } from "../config/prisma.js";
import { recordAreaKey, recordAreaWhere } from "../utils/areaAccess.js";
import { romeHHMM } from "../utils/romeTime.js";
import { esTargaVisible, targasVisiblesDe } from "../utils/visibilidadCliente.js";
import { sendPushToUserIds } from "./pushNotification.service.js";
import { comoServicioOriginal } from "./relevoCliente.service.js";

// Avisos al celular de los usuarios de una empresa cliente (casilla AVISOS), en italiano: cuando su servicio sale, cuando se atrasa (en camino, o ya pasada
// la ETA sin haber llegado), cuando llega y cuando se entrega. Los dispara el monitor de seguimiento (cada pocos minutos, ver runSeguimientoAlerts). Cada aviso se manda una sola vez
// por servicio (se guarda en AvisoCliente, asi sobrevive a un reinicio); el de retraso se repite solo si el atraso crece mucho.

const MIN_MS = 60 * 1000;
const RETRASO_REPETIR_MIN = 15;
const ENTREGADO_RECIENTE_MS = 30 * MIN_MS;
const GUARDAR_DIAS = 3;

const hora = (iso) => (iso ? romeHHMM(new Date(iso)) : null);
// 184 -> "3 h 4 min", 120 -> "2 h", 45 -> "45 min".
const duracion = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`);

// servicios: los viajes en camino que calcula getSeguimiento (con clienteId). retrasoAvisoMin: desde cuantos minutos de atraso se avisa.
export const processClienteAvisos = async (servicios, now, { retrasoAvisoMin = 5, enviar = sendPushToUserIds } = {}) => {
  // Destinatarios: usuarios cliente activos con la casilla de avisos, ligados a una empresa y/o a spedizioni (areas).
  const users = await prisma.user.findMany({
    where: {
      cargo: "CLIENTE",
      estado: "ACTIVO",
      clienteModulos: { has: "AVISOS" },
      OR: [{ clienteId: { not: null } }, { clienteAreas: { isEmpty: false } }],
    },
    select: { id: true, clienteId: true, clienteAreas: true, clienteVehiculos: true },
  });
  if (!users.length) return;
  // A quien le toca un servicio: los de su empresa y los que siguen su spedizione.
  const recipientsOf = (clienteId, areaKey) =>
    users.filter((u) => (u.clienteId && u.clienteId === clienteId) || u.clienteAreas.includes(areaKey)).map((u) => u.id);

  // Sin los servicios con mas de 12 h de retraso (olvidados): al cliente no se le avisa de eso.
  const enCamino = servicios.filter((s) => (s.retrasoMin ?? 0) <= CLIENTE_RETRASO_MAX_MIN && recipientsOf(s.clienteId, s.tipo).length > 0);
  const empresas = [...new Set(users.map((u) => u.clienteId).filter(Boolean))];
  const areas = [...new Set(users.flatMap((u) => u.clienteAreas))];
  const alcance = [...(empresas.length ? [{ clientId: { in: empresas } }] : []), ...(areas.length ? [recordAreaWhere({ cargo: "ADMIN", areasPermitidas: areas })] : [])];
  const entregadosRaw = await prisma.record.findMany({
    where: { AND: [{ OR: alcance }, { estado: "CONSEGNATO", updatedAt: { gte: new Date(now - ENTREGADO_RECIENTE_MS) } }] },
    select: { id: true, codigo: true, clientId: true, spedizzione: true, extrasPiazzaZona: true, vehicle: { select: { targa: true } } },
  });
  const entregados = (await comoServicioOriginal(entregadosRaw))
    .map((r) => ({ ...r, destinatarios: recipientsOf(r.clientId, recordAreaKey(r)) }))
    .filter((r) => r.destinatarios.length > 0);

  // Servicios cuya ETA ya paso sin haber llegado y que no estan en el seguimiento en camino (todavia no salieron, o sin GPS): tambien se avisa (una sola vez).
  const enCaminoIds = new Set(enCamino.map((s) => s.id));
  const atrasadosRaw = await prisma.record.findMany({
    where: {
      AND: [
        { OR: alcance },
        { estado: { in: ["IN_SOSPESO", "RITIRATO", "IN_CONSEGNA"] }, llegadaGpsAt: null, etaPendiente: false, eta: { lt: new Date(now - retrasoAvisoMin * MIN_MS), gte: new Date(now - CLIENTE_RETRASO_MAX_MIN * MIN_MS) } },
      ],
    },
    select: { id: true, codigo: true, eta: true, clientId: true, spedizzione: true, extrasPiazzaZona: true, vehicle: { select: { targa: true } } },
  });
  const atrasados = (await comoServicioOriginal(atrasadosRaw))
    .filter((r) => !enCaminoIds.has(r.id))
    .map((r) => ({ ...r, destinatarios: recipientsOf(r.clientId, recordAreaKey(r)) }))
    .filter((r) => r.destinatarios.length > 0);

  const ids = [...new Set([...enCamino.map((s) => s.id), ...entregados.map((r) => r.id), ...atrasados.map((r) => r.id)])];
  if (!ids.length) return;
  const previos = await prisma.avisoCliente.findMany({ where: { recordId: { in: ids } }, select: { recordId: true, tipo: true, valor: true } });
  const visto = new Map(previos.map((a) => [`${a.recordId}:${a.tipo}`, a]));
  const has = (id, tipo) => visto.has(`${id}:${tipo}`);

  const avisos = []; // { recordId, tipo, valor, destinatarios, title, body }
  for (const s of enCamino) {
    const base = { recordId: s.id, destinatarios: recipientsOf(s.clienteId, s.tipo), targa: s.vehiculo };
    if (!has(s.id, "SALIDA")) {
      avisos.push({
        ...base,
        tipo: "SALIDA",
        title: "Il tuo servizio è partito",
        body: (targa) => `${s.codigo}${targa} è in viaggio${s.llegadaEstimada ? `. Arrivo stimato: ${hora(s.llegadaEstimada)}` : ""}.`,
      });
    }
    const retraso = Math.max(0, s.retrasoMin ?? 0);
    const antes = visto.get(`${s.id}:RETRASO`);
    if (!s.llego && retraso >= retrasoAvisoMin && (!antes || retraso - (antes.valor ?? 0) >= RETRASO_REPETIR_MIN)) {
      avisos.push({
        ...base,
        tipo: "RETRASO",
        valor: retraso,
        title: "Il tuo servizio arriverà in ritardo",
        body: (targa) => `${s.codigo}${targa} arriverà con circa ${duracion(retraso)} di ritardo${s.llegadaEstimada ? `, alle ${hora(s.llegadaEstimada)}` : ""}.`,
      });
    }
    if (s.llego && !has(s.id, "LLEGADA")) {
      avisos.push({ ...base, tipo: "LLEGADA", title: "Il tuo servizio è arrivato", body: (targa) => `${s.codigo}${targa} è arrivato a destinazione${s.llegoAt ? ` alle ${hora(s.llegoAt)}` : ""}.` });
    }
  }
  for (const r of atrasados) {
    if (has(r.id, "RETRASO")) continue;
    const min = Math.round((now - r.eta.getTime()) / MIN_MS);
    avisos.push({
      recordId: r.id,
      destinatarios: r.destinatarios,
      targa: r.vehicle?.targa,
      tipo: "RETRASO",
      valor: min,
      title: "Servizio in ritardo",
      body: (targa) => `${r.codigo}${targa} non è ancora arrivato: l'ETA delle ${hora(r.eta)} è passata da ${duracion(min)}.`,
    });
  }
  const llegaron = new Set(avisos.filter((a) => a.tipo === "LLEGADA").map((a) => a.recordId));
  for (const r of entregados) {
    if (has(r.id, "ENTREGA")) continue;
    // Si ya se aviso que llego, la entrega queda anotada sin repetir la notificacion.
    const yaAvisadoLlegada = has(r.id, "LLEGADA") || llegaron.has(r.id);
    avisos.push({
      recordId: r.id,
      destinatarios: r.destinatarios,
      targa: r.vehicle?.targa,
      tipo: "ENTREGA",
      silencioso: yaAvisadoLlegada,
      title: "Servizio consegnato",
      body: (targa) => `${r.codigo}${targa} è stato consegnato.`,
    });
  }

  // Primero se anota (para no repetir si algo falla a mitad) y despues se manda.
  for (const a of avisos) {
    await prisma.avisoCliente.upsert({
      where: { recordId_tipo: { recordId: a.recordId, tipo: a.tipo } },
      create: { recordId: a.recordId, tipo: a.tipo, valor: a.valor ?? null },
      update: { valor: a.valor ?? null },
    });
  }
  // La matricula solo se nombra a quien tiene marcado ese vehiculo: cada aviso sale en dos grupos, con y sin ella.
  const targasDe = new Map();
  for (const u of users) targasDe.set(u.id, await targasVisiblesDe(u.clienteVehiculos));
  const envios = avisos
    .filter((a) => !a.silencioso)
    .flatMap((a) => {
      const conTarga = a.destinatarios.filter((id) => esTargaVisible(a.targa, targasDe.get(id)));
      const sinTarga = a.destinatarios.filter((id) => !conTarga.includes(id));
      return [
        [conTarga, ` (${a.targa})`],
        [sinTarga, ""],
      ]
        .filter(([ids]) => ids.length)
        .map(([ids, targa]) => enviar(ids, { title: a.title, body: a.body(targa), data: { type: "cliente-servicio", recordId: a.recordId, aviso: a.tipo.toLowerCase() } }));
    });
  await Promise.allSettled(envios);

  await prisma.avisoCliente.deleteMany({ where: { createdAt: { lt: new Date(now - GUARDAR_DIAS * 24 * 60 * MIN_MS) } } }).catch(() => {});
};
