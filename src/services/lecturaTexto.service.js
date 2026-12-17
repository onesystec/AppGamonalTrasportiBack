import { prisma } from "../config/prisma.js";
import { sinDatosDeParada } from "../utils/paradaGiro.js";
import { romeDay, romeHHMM } from "../utils/romeTime.js";
import { leerServicioConIa } from "./lecturaIa.service.js";
import { combinarLectura, elegirEjemplos, lugaresConocidos, TIPO_TEXTO_EXTRA } from "./lecturaTexto.js";

// Lo que la oficina ya confirmo, para que cada lectura salga mejor que la anterior. Si la lectura quedo unida a un servicio se usa el
// servicio TAL COMO ESTA HOY (con lo que se corrigio despues de guardarlo); un servicio borrado no sirve de ejemplo.
const HISTORIAL = 300;
// El mismo tope diario por persona que las fotos (ver lectura.service.js).
const TOPE_IA_DIARIO = 80;

const ejemplosConfirmados = async () => {
  const lecturas = await prisma.lecturaComprobante.findMany({
    where: { tipo: TIPO_TEXTO_EXTRA, confirmadoAt: { not: null }, textoOcr: { not: null } },
    orderBy: { confirmadoAt: "desc" },
    take: HISTORIAL,
    select: { textoOcr: true, final: true },
  });
  const ids = lecturas.map((l) => l.final?.recordId).filter(Boolean);
  const records = ids.length
    ? await prisma.record.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          codigo: true,
          eta: true,
          etaPendiente: true,
          salidaDireccion: true,
          mercePesoKg: true,
          merceBultos: true,
          merceDimensiones: true,
          stops: { select: { direccion: true }, orderBy: { orden: "asc" } },
        },
      })
    : [];
  const porId = new Map(records.map((r) => [r.id, r]));
  const texto = (v) => (v == null ? null : String(v));

  return lecturas.flatMap(({ textoOcr, final }) => {
    if (!final?.recordId) return [{ textoOcr, final }];
    const r = porId.get(final.recordId);
    if (!r) return [];
    const eta = r.etaPendiente || !r.eta ? null : r.eta;
    return [
      {
        textoOcr,
        final: {
          codigo: final.codigo ? r.codigo : null,
          ritiro: r.salidaDireccion,
          consegna: r.stops.length ? sinDatosDeParada(r.stops.at(-1).direccion) : null,
          paradas: r.stops.length > 1 ? r.stops.map((s) => s.direccion) : null,
          dia: eta ? romeDay(eta) : null,
          hora: eta ? romeHHMM(eta) : null,
          bultos: texto(r.merceBultos),
          pesoKg: texto(r.mercePesoKg),
          dimensiones: r.merceDimensiones,
        },
      },
    ];
  });
};

// reglas: lo de parseServicioTexto (con eta como Date). Devuelve lo mismo que combinarLectura mas lecturaId. La IA o el historial nunca
// impiden leer: si fallan, quedan las reglas.
export const leerTextoExtra = async (actor, { reglas, mercancia }) => {
  const texto = reglas.descripcion.slice(0, 20000);
  const now = new Date();
  let ejemplos = [];
  let ia = null;
  try {
    ejemplos = await ejemplosConfirmados();
    const desde = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const usadas = await prisma.lecturaComprobante.count({ where: { userId: actor.id, createdAt: { gte: desde }, tokensEntrada: { gt: 0 } } });
    if (usadas < TOPE_IA_DIARIO) {
      ia = await leerServicioConIa(texto, { now, ejemplos: elegirEjemplos(texto, ejemplos), conocidos: lugaresConocidos(ejemplos) });
    }
  } catch (err) {
    console.error(`[lectura] Texto Extra Piazza sin IA: ${err.message}`);
  }

  const leido = combinarLectura({ reglas, mercancia, ia: ia?.modelo ? ia : null, texto, conocidos: lugaresConocidos(ejemplos), now });

  let lecturaId = null;
  try {
    ({ id: lecturaId } = await prisma.lecturaComprobante.create({
      data: {
        tipo: TIPO_TEXTO_EXTRA,
        userId: actor.id,
        formato: "EXTRA_PIAZZA",
        textoOcr: texto,
        propuestaBot: { codigo: reglas.codigo ?? null, ritiro: reglas.ritiro ?? null, consegna: reglas.ciudad ?? null },
        propuestaIa: ia?.modelo ? ia.valores : undefined,
        fuente: ia?.modelo ? "IA" : "BOT",
        modelo: ia?.modelo ?? null,
        tokensEntrada: ia?.tokensEntrada ?? 0,
        tokensSalida: ia?.tokensSalida ?? 0,
        costoUsd: ia ? ia.costoUsd.toFixed(6) : 0,
      },
      select: { id: true },
    }));
  } catch (err) {
    console.error(`[lectura] No se pudo guardar la lectura del texto: ${err.message}`);
  }
  return { ...leido, lecturaId };
};
