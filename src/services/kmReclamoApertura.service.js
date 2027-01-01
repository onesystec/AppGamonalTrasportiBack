import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_CORREO } from "../constants/sinAsignar.js";
import { debeAbrirReclamo, PLAZO_DECLARAR_HORAS } from "../utils/kmReclamo.js";
import { kmFacturables } from "../utils/kmFacturables.js";
import { sendPushToUserIds } from "./pushNotification.service.js";

// Abrir y cerrar el pedido de km cuando un servicio se anula o reprograma (o deja de estarlo). No depende de los servicios de
// anulacion / reprogramacion: ellos llaman aca.

// Lo que hace falta saber de un servicio ANTES de cortarlo.
export const SELECT_PREVIO = {
  id: true,
  codigo: true,
  estado: true,
  driverId: true,
  fechaServicio: true,
  fechaRetiro: true,
  retiroConfirmadoAt: true,
  compactadoId: true,
  servicioOrigenId: true,
  continuaciones: { select: { id: true } },
  kmReclamoEstado: true,
  anuladoAt: true,
  reprogramadoAt: true,
  kilometros: true,
  spedizzione: true,
};

export const fotoPrevia = (ids) => prisma.record.findMany({ where: { id: { in: ids } }, select: SELECT_PREVIO });

// tipo: ANULADO | REPROGRAMADO. origen: OFICINA | APP | PEDIDO.
export const abrirReclamoSiCorresponde = async (previo, { tipo, origen, now = new Date() }) => {
  if (!debeAbrirReclamo(previo, now.getTime())) return false;
  const chofer = await prisma.user.findUnique({ where: { id: previo.driverId }, select: { correoElectronico: true } });
  if (!chofer || chofer.correoElectronico === SIN_ASIGNAR_CORREO) return false;
  const plazoAt = new Date(now.getTime() + PLAZO_DECLARAR_HORAS * 60 * 60 * 1000);
  await prisma.record.update({
    where: { id: previo.id },
    data: {
      kmReclamoEstado: "POR_DECLARAR",
      kmReclamo: {
        tipo,
        origen,
        creadoAt: now.toISOString(),
        plazoAt: plazoAt.toISOString(),
        kmPlanificados: kmFacturables(previo),
        declarado: null,
        resolucion: null,
      },
    },
    select: { id: true },
  });
  // Best-effort: un fallo de push no debe romper la anulacion.
  void sendPushToUserIds([previo.driverId], {
    title: "Declara tus km",
    body: `${previo.codigo} se ${tipo === "ANULADO" ? "anuló" : "reprogramó"}: tienes ${PLAZO_DECLARAR_HORAS} horas para declarar los km que hiciste.`,
    data: { type: "km-declarar", recordId: previo.id },
  }).catch(() => {});
  return true;
};

// El servicio deja de estar anulado / reprogramado: el pedido ya no aplica. Si estaba aprobado, se borra tambien la jornada que salio de el.
export const cerrarReclamo = async (recordId) => {
  const record = await prisma.record.findUnique({ where: { id: recordId }, select: { kmReclamoEstado: true } });
  if (!record?.kmReclamoEstado) return;
  await prisma.record.update({
    where: { id: recordId },
    data: {
      kmReclamoEstado: null,
      kmReclamo: Prisma.DbNull,
      ...(record.kmReclamoEstado === "APROBADO"
        ? { horaInicioReal: null, horaFinReal: null, horasDia: null, horasNoche: null, tiempoEspera: null, horasEstado: null, horasRevisadasAt: null, horasRevisadaPorId: null }
        : {}),
    },
    select: { id: true },
  });
};
