import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/AppError.js";
import { compressImage } from "../utils/imageProcessor.js";
import { listMetodos } from "./combustible.service.js";
import { getObjectBuffer } from "./storage.service.js";
import { iaDisponible, leerConIa } from "./lecturaIa.service.js";
import {
  CAMPOS,
  buscarMetodo,
  MUESTRAS_PARA_GRADUAR,
  OBLIGATORIOS,
  entrenar,
  formatoDe,
  normalizarValor,
  predecir,
  rendimiento,
} from "./lecturaBot.js";
import { CAMPOS_TEXTO } from "./lecturaTexto.js";

// Aun graduado, 1 de cada 20 fotos se sigue leyendo con IA para notar si un formato cambio.
const AUDITORIA = 0.05;
// Tope de lecturas con IA por persona y dia: nadie puede disparar el gasto.
const TOPE_IA_DIARIO = 80;
const EJEMPLOS = 600;
// Un comprobante en PDF pesa poco: uno mas grande (muchas paginas) se completa a mano para no disparar el gasto.
const PDF_MAX_IA = 5 * 1024 * 1024;

const modelos = new Map(); // tipo -> { modelo, hasta }
const modeloDe = async (tipo) => {
  const guardado = modelos.get(tipo);
  if (guardado && guardado.hasta > Date.now()) return guardado.modelo;
  const ejemplos = await prisma.lecturaComprobante.findMany({
    where: { tipo, confirmadoAt: { not: null }, textoOcr: { not: null } },
    orderBy: { confirmadoAt: "desc" },
    take: EJEMPLOS,
    select: { textoOcr: true, final: true },
  });
  const modelo = entrenar(tipo, ejemplos);
  modelos.set(tipo, { modelo, hasta: Date.now() + 5 * 60 * 1000 });
  return modelo;
};

const recientesDe = (tipo, formato) =>
  prisma.lecturaComprobante.findMany({
    where: { tipo, formato, confirmadoAt: { not: null }, textoOcr: { not: null } },
    orderBy: { confirmadoAt: "desc" },
    take: MUESTRAS_PARA_GRADUAR,
    select: { propuestaBot: true, propuestaIa: true, final: true },
  });

export const leerFoto = async (actor, { tipo, textoOcr }, file) => {
  const esPdf = file?.mimetype === "application/pdf";
  if (!file || (!esPdf && !file.mimetype.startsWith("image/"))) throw new AppError("Toma una foto o elige el archivo del comprobante", 400);
  const texto = textoOcr?.trim() || null;
  const metodos = tipo === "CARBURANTE" ? (await listMetodos()).map((m) => m.nombre) : [];
  let formato = "GENERICO";

  let bot = null;
  let graduado = false;
  if (texto) {
    const modelo = await modeloDe(tipo);
    formato = formatoDe(tipo, texto, metodos, modelo);
    bot = predecir(tipo, texto, modelo, { metodos });
    graduado = rendimiento(tipo, await recientesDe(tipo, formato)).graduado;
  }
  const botBasta = graduado && OBLIGATORIOS[tipo].every((c) => bot.valores[c] && bot.seguridad[c] >= 0.9);

  let ia = null;
  if ((!botBasta || Math.random() < AUDITORIA) && !(esPdf && file.size > PDF_MAX_IA)) {
    const hoy = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const usadas = await prisma.lecturaComprobante.count({ where: { userId: actor.id, createdAt: { gte: hoy }, tokensEntrada: { gt: 0 } } });
    if (usadas < TOPE_IA_DIARIO) {
      ia = esPdf ? await leerConIa(tipo, file.buffer, "application/pdf") : await leerConIa(tipo, await compressImage(file.buffer));
    }
  }

  // La IA solo ve la foto: si no reconocio una gasolinera conocida y el bot si (por el emisor del ticket), vale la del bot.
  let marcaDelBot = false;
  if (tipo === "CARBURANTE" && ia) {
    // El programa de cobro que imprime el ticket no es la gasolinera.
    if (/stationway|postpay|nexi|sumup/i.test(ia.valores.metodo ?? "")) ia.valores.metodo = null;
    const conocida = buscarMetodo(ia.valores.metodo ?? "", metodos);
    marcaDelBot = !conocida && Boolean(bot?.valores.metodo);
    if (conocida) ia.valores.metodo = conocida;
    else if (marcaDelBot) ia.valores.metodo = bot.valores.metodo;
  }

  const leyoIa = Boolean(ia && Object.values(ia.valores).some(Boolean));
  const fuente = leyoIa ? "IA" : bot && Object.keys(bot.valores).length ? "BOT" : "MANUAL";
  const origen = leyoIa ? ia.valores : bot?.valores ?? {};
  const valores = Object.fromEntries(CAMPOS[tipo].map((c) => [c, origen[c] ?? null]));
  const dudosos = CAMPOS[tipo].filter((c) => {
    if (!valores[c]) return true;
    if (leyoIa) return !(c === "metodo" && marcaDelBot) && ia.dudosos.includes(c);
    return (bot.seguridad[c] ?? 0) < 0.9;
  });

  const lectura = await prisma.lecturaComprobante.create({
    data: {
      tipo,
      userId: actor.id,
      formato,
      textoOcr: texto,
      propuestaBot: bot?.valores ?? undefined,
      propuestaIa: ia?.valores ?? undefined,
      fuente,
      modelo: ia?.modelo ?? null,
      tokensEntrada: ia?.tokensEntrada ?? 0,
      tokensSalida: ia?.tokensSalida ?? 0,
      costoUsd: ia ? ia.costoUsd.toFixed(6) : 0,
    },
    select: { id: true },
  });
  return { lecturaId: lectura.id, valores, dudosos, fuente };
};

export const confirmarLectura = async (actor, id, final) => {
  const lectura = await prisma.lecturaComprobante.findUnique({ where: { id }, select: { userId: true, tipo: true, confirmadoAt: true } });
  if (!lectura || lectura.userId !== actor.id) throw new AppError("Lectura no encontrada", 404);
  if (lectura.confirmadoAt) return;
  // Sin CAMPOS de comprobante es un texto de servicio (ver lecturaTexto.js).
  const limpio = Object.fromEntries((CAMPOS[lectura.tipo] ?? CAMPOS_TEXTO).map((c) => [c, final?.[c] ? String(final[c]).slice(0, 300) : null]));
  await prisma.lecturaComprobante.update({ where: { id }, data: { final: limpio, confirmadoAt: new Date() } });
  modelos.delete(lectura.tipo);
};

// Para la oficina: cuanto acierta el bot por tipo y formato, y cuanto se gasto en IA este mes.
export const estadoLecturas = async () => {
  const inicioMes = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const [formatos, mes, conIa, total] = await Promise.all([
    prisma.lecturaComprobante.groupBy({ by: ["tipo", "formato"], where: { tipo: { in: Object.keys(CAMPOS) }, confirmadoAt: { not: null } }, _count: { _all: true } }),
    prisma.lecturaComprobante.aggregate({ where: { createdAt: { gte: inicioMes } }, _sum: { costoUsd: true } }),
    prisma.lecturaComprobante.count({ where: { tipo: { in: Object.keys(CAMPOS) }, createdAt: { gte: inicioMes }, tokensEntrada: { gt: 0 } } }),
    prisma.lecturaComprobante.count({ where: { tipo: { in: Object.keys(CAMPOS) }, createdAt: { gte: inicioMes } } }),
  ]);
  const detalle = await Promise.all(
    formatos.map(async (f) => ({
      tipo: f.tipo,
      formato: f.formato,
      confirmadas: f._count._all,
      ...rendimiento(f.tipo, await recientesDe(f.tipo, f.formato)),
    }))
  );
  return { iaDisponible: iaDisponible(), fotosDelMes: total, fotosConIaDelMes: conIa, costoUsdDelMes: Number(mes._sum.costoUsd ?? 0), formatos: detalle };
};

// Prueba la IA sobre cargas de combustible ya guardadas y la compara con lo que escribio el chofer. No modifica nada.
export const probarConCombustible = async (limite) => {
  if (!iaDisponible()) throw new AppError("Falta configurar ANTHROPIC_API_KEY en el servidor", 503);
  const cargas = await prisma.registroCombustible.findMany({
    where: { comprobanteKey: { not: null, endsWith: ".webp" } },
    orderBy: { createdAt: "desc" },
    take: limite,
    select: { id: true, comprobanteKey: true, monto: true, fecha: true, fechaHora: true, metodo: true },
  });
  const aciertos = { monto: 0, fecha: 0, hora: 0, metodo: 0 };
  let leidas = 0;
  let costoUsd = 0;
  for (const c of cargas) {
    const ia = await leerConIa("CARBURANTE", await getObjectBuffer(c.comprobanteKey));
    if (!ia) continue;
    leidas += 1;
    costoUsd += ia.costoUsd;
    const real = {
      monto: normalizarValor("monto", c.monto),
      fecha: c.fecha.toISOString().slice(0, 10),
      hora: c.fechaHora ? c.fechaHora.toLocaleTimeString("en-GB", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit" }) : null,
      metodo: normalizarValor("metodo", c.metodo),
    };
    for (const k of Object.keys(aciertos)) {
      const leido = normalizarValor(k, ia.valores[k]);
      const bien = k === "metodo" ? leido && real[k] && (leido.includes(real[k]) || real[k].includes(leido)) : leido === real[k];
      if (bien) aciertos[k] += 1;
    }
  }
  return { leidas, aciertos, costoUsd: Number(costoUsd.toFixed(4)), costoPorFotoUsd: leidas ? Number((costoUsd / leidas).toFixed(5)) : null };
};
