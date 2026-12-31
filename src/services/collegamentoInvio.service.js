import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { targaParaCliente, targasVisiblesDe } from "../utils/visibilidadCliente.js";
import { lookup } from "node:dns/promises";
import { Prisma } from "@prisma/client";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { SIN_ASIGNAR_CORREO } from "../constants/sinAsignar.js";
import { OPEN_STATES } from "../models/compactado.model.js";
import { esDhlRemoto } from "../constants/pruebaEntrega.js";
import { AppError } from "../utils/AppError.js";
import { hostPrivato } from "../utils/codiceCollegamento.js";
import { decryptSecret } from "../utils/secretBox.js";
import { aVistaCliente, MARCA_DE_PASE, originalDe } from "./relevoCliente.service.js";

// Llamadas SALIENTES de Gamonal a la otra app One Driver (App Piazza) y utilidades comunes (ver model Collegamento).
// Sincroniza el estado y los adjuntos de servicios vinculados. Las notificaciones automáticas no bloquean la operación original.

export const sha256 = (testo) => createHash("sha256").update(String(testo)).digest("hex");
export const nuovoToken = () => randomBytes(32).toString("base64url");

// Comparacion en tiempo constante del token recibido contra el hash guardado.
export const stessoHash = (token, hash) => {
  if (typeof token !== "string" || !token || !hash) return false;
  const a = Buffer.from(sha256(token));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const nomeAzienda = () => env.EMPRESA_RAZON_SOCIAL || env.EMPRESA_NOMBRE;

const TIMEOUT_MS = 10_000;

// En produccion la direccion debe resolver SOLO a IP publicas (un nombre que apunte a 127.0.0.1 o a una red interna se rechaza: DNS rebinding / SSRF).
export const controllaDestinazione = async (baseUrl) => {
  if (env.NODE_ENV !== "production") return;
  let indirizzi;
  try {
    indirizzi = await lookup(new URL(baseUrl).hostname, { all: true });
  } catch {
    throw new AppError("L'altra app non risponde (irraggiungibile)", 502);
  }
  if (!indirizzi.length || indirizzi.some((i) => hostPrivato(i.address))) throw new AppError("Indirizzo dell'altra app non ammesso", 400);
};

// Llamada POST al API publico de collegamenti de la otra app. Lanza AppError 502; err.riprova = true si vale la pena reintentar (no responde / error 5xx / 429).
export const chiamaRemoto = async (baseUrl, percorso, { token, body, contentType } = {}) => {
  await controllaDestinazione(baseUrl);
  const foto = Buffer.isBuffer(body);
  let res;
  try {
    res = await fetch(`${baseUrl}/api/collegamenti/pubblico${percorso}`, {
      method: "POST",
      headers: { "Content-Type": foto ? (contentType ?? "image/webp") : "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: foto ? body : JSON.stringify(body ?? {}),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const e = new AppError(`L'altra app non risponde (${err.name === "TimeoutError" ? "tempo scaduto" : "irraggiungibile"})`, 502);
    e.riprova = true;
    throw e;
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = new AppError(json?.message ? `L'altra app: ${json.message}` : `L'altra app ha risposto ${res.status}`, 502);
    e.riprova = res.status >= 500 || res.status === 429;
    throw e;
  }
  return json?.data ?? {};
};

export const chiamaCollegamento = (collegamento, percorso, body, { contentType } = {}) => {
  if (!collegamento.tokenUscente || !collegamento.remotoId) throw new AppError("Collegamento non ancora attivo", 409);
  return chiamaRemoto(collegamento.remotoUrl, `/${collegamento.remotoId}${percorso}`, { token: decryptSecret(collegamento.tokenUscente), body, contentType });
};

// Render duerme las apps gratuitas: se reintenta con espera creciente (2 s, 8 s, 30 s) solo si el fallo es transitorio.
export const ESPERAS_MS = [2000, 8000, 30000];
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
export const chiamaConRiprova = async (collegamento, percorso, body, { esperas = ESPERAS_MS, chiama = chiamaCollegamento, contentType } = {}) => {
  for (let intento = 0; ; intento += 1) {
    try {
      return await chiama(collegamento, percorso, body, { contentType });
    } catch (err) {
      if (!err.riprova || intento >= esperas.length) throw err;
      await dormir(esperas[intento]);
    }
  }
};

const esigeApplicato = (esito) => {
  if (esito.ignorato === true) {
    const motivo = typeof esito.motivo === "string" && esito.motivo.trim()
      ? esito.motivo.trim()
      : "Servizio remoto assente o non assegnato a questo fornitore";
    throw new AppError(`L'altra app ha ignorato l'aggiornamento: ${motivo}`, 502);
  }
};

const inviaAggiornamento = async (collegamento, body, options) =>
  esigeApplicato(await chiamaConRiprova(collegamento, "/aggiornamenti", body, options));

// Recuerda el ultimo problema (se ve en la lista de conexiones) o lo borra cuando vuelve a funcionar.
export const segnaEsito = (collegamentoId, err) =>
  prisma.collegamento
    .update({ where: { id: collegamentoId }, data: err ? { ultimoErrore: String(err.message ?? err).slice(0, 300), ultimoErroreAt: new Date() } : { ultimoErrore: null, ultimoErroreAt: null } })
    .catch(() => {});

const seguro = (nome, promesa) => promesa.catch((err) => console.error(`[collegamenti] ${nome}:`, err.message));

// ---- Estado que se avisa a la otra app ----

const nomePersona = (p) => (p && p.correoElectronico !== SIN_ASIGNAR_CORREO ? `${p.nombre} ${p.apellido}`.trim() : null);

// Las fichas internas "Sin asignar" cuentan como vacío.
export const datiAggiornamento = (record, visibles) => ({
  estado: record.estado,
  autista: nomePersona(record.driver),
  // Mientras el servicio abierto espera que el chofer acepte, la targa todavia no esta confirmada.
  targa: !(OPEN_STATES.includes(record.estado) && ["PENDIENTE", "VEHICULO_PENDIENTE"].includes(record.aceptacionChofer)) ? targaParaCliente(record.vehicle, visibles) : null,
});

// El Milano N / Roma N con el que Gamonal hace un servicio DHL: la otra app lo usa en lugar del suyo. Sin numero (o si no es DHL) no se manda nada.
const datoAplicativo = (solicitud, record) => (esDhlRemoto(solicitud) && record.aplicativo ? { aplicativo: record.aplicativo } : {});

// Llegada estimada calculada al confirmar el retiro (ver avisarLlegadaEstimada). Solo mientras el servicio sigue abierto.
const datoLlegada = (solicitud, record) =>
  solicitud.llegadaEstimada?.hora && OPEN_STATES.includes(record.estado)
    ? { arrivoStimato: solicitud.llegadaEstimada.hora, arrivoFonte: solicitud.llegadaEstimada.fuente === "CELULAR" ? "TELEFONO" : "VEICOLO" }
    : {};

// Campo por campo (Postgres guarda el JSON con otro orden de claves, asi que no sirve comparar el texto).
export const stessiDati = (a, b) => Boolean(a && b) && a.estado === b.estado && (a.autista ?? null) === (b.autista ?? null) && (a.targa ?? null) === (b.targa ?? null) && (a.aplicativo ?? null) === (b.aplicativo ?? null) && (a.arrivoStimato ?? null) === (b.arrivoStimato ?? null);

const INCLUDE_SYNC = {
  collegamento: true,
  empresa: { include: { collegamento: true } },
  record: { select: { id: true, estado: true, aplicativo: true, aceptacionChofer: true, driver: { select: { nombre: true, apellido: true, correoElectronico: true } }, vehicle: { select: { targa: true } }, ...MARCA_DE_PASE } },
};
// Lo que se toma de quien lleva ahora un paquete pasado entre choferes.
const DEL_ULTIMO_TRAMO = { aceptacionChofer: true, driver: INCLUDE_SYNC.record.select.driver, vehicle: INCLUDE_SYNC.record.select.vehicle };

// Lo vinculado con la otra app es el servicio original: lo que pase en un tramo (entrega, foto) se avisa sobre el.
const buscarVinculada = async (args, recordId) => {
  const solicitud = await prisma.solicitudServicio.findFirst(args(recordId));
  if (solicitud || !recordId) return solicitud;
  const original = await originalDe(recordId).catch(() => recordId);
  return original === recordId ? null : prisma.solicitudServicio.findFirst(args(original));
};

// Una solicitud desconectada solo puede usar una conexión aprobada con la misma ficha.
const collegamentoAttivo = (solicitud) => {
  const collegamento = solicitud.collegamento ?? solicitud.empresa?.collegamento;
  if (collegamento?.stato !== "ATTIVO" || collegamento.ruolo !== "CLIENTE") {
    throw new AppError("Non c'è un collegamento attivo per il cliente di questa richiesta", 409);
  }
  return collegamento;
};

export const inviaAllegato = async ({ id, recordId, tipoArchivo }, buffer, contentType) => {
  const solicitud = await buscarVinculada(
    (idServicio) => ({
      where: { recordId: idServicio, recordRemotoId: { not: null }, estado: "ACEPTADA" },
      include: { collegamento: true, empresa: { include: { collegamento: true } } },
    }),
    recordId
  );
  if (!solicitud) return false;
  const collegamento = collegamentoAttivo(solicitud);
  const percorso = `/servizi/${encodeURIComponent(solicitud.recordRemotoId)}/bolle/${encodeURIComponent(id)}?tipoArchivo=${encodeURIComponent(tipoArchivo)}`;
  try {
    const esito = await chiamaConRiprova(collegamento, percorso, buffer, { contentType });
    esigeApplicato(esito);
    if (esito.ok !== true) throw new AppError("L'altra app non ha confermato la ricezione dell’allegato", 502);
    return true;
  } catch (err) {
    await segnaEsito(collegamento.id, err);
    throw err;
  }
};

export const notificaAllegato = (file, buffer, contentType) => seguro("allegato", inviaAllegato(file, buffer, contentType));

// Avisa a la otra app el estado, chofer y targa actuales de un servicio que vino por una conexion. Solo manda si algo cambio desde el ultimo aviso
// (se puede llamar las veces que haga falta). forzar = true manda de nuevo igual ("Reinvia"). Lanza el error (para el boton); los disparos
// automaticos usan sincronizzaSicuro.
export const sincronizza = async ({ solicitudId, recordId }, { forzar = false, esperas } = {}) => {
  if (!solicitudId && !recordId) return { inviato: false };
  const solicitud = await buscarVinculada(
    (idServicio) => ({
      where: {
        ...(solicitudId ? { id: solicitudId, recordId: { not: null } } : { recordId: idServicio }),
        recordRemotoId: { not: null },
        estado: "ACEPTADA",
      },
      include: INCLUDE_SYNC,
    }),
    solicitudId ? null : recordId
  );
  if (!solicitud?.record) {
    if (forzar) throw new AppError("La richiesta non ha un servizio collegato da reinviare", 409);
    return { inviato: false };
  }

  const collegamento = collegamentoAttivo(solicitud);
  const [record] = await aVistaCliente([solicitud.record], DEL_ULTIMO_TRAMO);
  const dati = { ...datiAggiornamento(record, await targasVisiblesDe(collegamento.vehiculosCondivisos)), ...datoAplicativo(solicitud, record), ...datoLlegada(solicitud, record) };
  // Nombre de quien firmo la bolla: va con el aviso de entrega (y se vuelve a mandar con "Reinvia").
  const prueba = dati.estado === "CONSEGNATO" ? await prisma.pruebaEntrega.findUnique({ where: { recordId: solicitud.record.id } }) : null;
  const mandarPrueba = Boolean(prueba && (forzar || !prueba.enviadaAt));
  if (!forzar && !mandarPrueba && solicitud.collegamentoId && stessiDati(dati, solicitud.ultimoEnviado)) return { inviato: false };
  try {
    const ricezione = mandarPrueba ? { ricevutoDa: prueba.recibidoPor, motivoSenzaFirma: prueba.motivo } : {};
    await inviaAggiornamento(collegamento, { recordId: solicitud.recordRemotoId, tipo: "AGGIORNAMENTO", ...dati, ...ricezione }, esperas ? { esperas } : undefined);
    if (mandarPrueba) await prisma.pruebaEntrega.update({ where: { id: prueba.id }, data: { enviadaAt: new Date() } });
    await prisma.solicitudServicio.updateMany({
      where: { id: solicitud.id, collegamentoId: solicitud.collegamentoId },
      data: { ultimoEnviado: dati, collegamentoId: collegamento.id },
    });
    await segnaEsito(collegamento.id, null);
    return { inviato: true };
  } catch (err) {
    await segnaEsito(collegamento.id, err);
    throw err;
  }
};

export const sincronizzaSicuro = (ref) => seguro("aggiornamento", sincronizza(ref));

// El chofer confirmo el retiro: si el servicio vino de una app conectada, se calcula la llegada estimada (calcular), se guarda y se manda.
// Nunca bloquea ni rompe el retiro; si la otra app no responde, queda guardada y se reintenta (ver riprovaArriviStimati).
export const avisarLlegadaEstimada = (recordId, calcular) =>
  seguro(
    "arrivo stimato",
    (async () => {
      const solicitud = await buscarVinculada(
        (idServicio) => ({ where: { recordId: idServicio, recordRemotoId: { not: null }, estado: "ACEPTADA" }, select: { id: true } }),
        recordId
      );
      if (!solicitud) return;
      const llegadaEstimada = await calcular();
      if (!llegadaEstimada) return;
      await prisma.solicitudServicio.update({ where: { id: solicitud.id }, data: { llegadaEstimada } });
      await sincronizza({ solicitudId: solicitud.id });
    })()
  );

// Llegadas estimadas del ultimo dia que la otra app quiza no recibio. Sin cambios pendientes, sincronizza no manda nada.
export const riprovaArriviStimati = async () => {
  const solicitudes = await prisma.solicitudServicio.findMany({
    where: { llegadaEstimada: { not: Prisma.DbNull }, estado: "ACEPTADA", recordRemotoId: { not: null }, updatedAt: { gt: new Date(Date.now() - 86400000) }, record: { estado: { in: OPEN_STATES } } },
    select: { id: true },
    take: 50,
  });
  for (const s of solicitudes) await sincronizza({ solicitudId: s.id }, { esperas: [] }).catch((err) => console.error("[collegamenti] arrivo stimato:", err.message));
};

// Pruebas de entrega que la otra app todavia no tiene (estaba dormida o sin red): se reintentan durante una semana.
export const riprovaProveDiConsegna = async () => {
  const pendientes = await prisma.pruebaEntrega.findMany({
    where: { enviadaAt: null, createdAt: { gt: new Date(Date.now() - 7 * 86400000) } },
    select: { recordId: true },
    orderBy: { createdAt: "asc" },
    take: 20,
  });
  for (const p of pendientes) await sincronizza({ recordId: p.recordId }, { esperas: [] }).catch((err) => console.error("[collegamenti] prova di consegna:", err.message));
};

const LOTE_APERTI = 200;

// Entregado y ya avisado como tal: no queda nada que mandar. Un paquete pasado a otro chofer se revisa siempre, porque el original figura
// entregado aunque el ultimo chofer todavia lo lleve.
const entregaAvisada = (s) => s.record.estado === "CONSEGNATO" && s.ultimoEnviado?.estado === "CONSEGNATO" && !s.record.continuaciones.some((c) => c.traspasoDesde);

// Despues de un cambio masivo (estado automatico, viaje compactado...): revisa los servicios abiertos que vinieron por una conexion, y los
// entregados cuyo aviso de entrega aun no salio. Todos, por lotes: un tope dejaria avisos sin mandar.
export const sincronizzaAperti = () =>
  seguro(
    "aggiornamenti",
    (async () => {
      let despuesDe = "";
      let lote;
      do {
        lote = await prisma.solicitudServicio.findMany({
          where: { id: { gt: despuesDe }, recordRemotoId: { not: null }, estado: "ACEPTADA", recordId: { not: null }, record: { estado: { notIn: ["ANNULLATO"] } } },
          select: { id: true, ultimoEnviado: true, record: { select: { estado: true, ...MARCA_DE_PASE } } },
          orderBy: { id: "asc" },
          take: LOTE_APERTI,
        });
        for (const s of lote) {
          if (entregaAvisada(s)) continue;
          await sincronizza({ solicitudId: s.id }).catch((err) => console.error("[collegamenti] aggiornamento:", err.message));
        }
        despuesDe = lote.at(-1)?.id;
      } while (lote.length === LOTE_APERTI);
    })()
  );

// ACCETTATO / RIFIUTATO de una solicitud que vino por una conexion. Nunca rompe la operacion que lo origina.
export const notificaEsitoSolicitud = (solicitud, tipo, motivo) =>
  seguro(
    `esito ${tipo}`,
    (async () => {
      if (!solicitud?.collegamentoId || !solicitud.recordRemotoId) return;
      const collegamento = await prisma.collegamento.findUnique({ where: { id: solicitud.collegamentoId } });
      if (!collegamento || collegamento.stato !== "ATTIVO") return;
      try {
        await inviaAggiornamento(collegamento, { recordId: solicitud.recordRemotoId, tipo, ...(motivo ? { motivo: String(motivo).slice(0, 500) } : {}) });
        await segnaEsito(collegamento.id, null);
      } catch (err) {
        await segnaEsito(collegamento.id, err);
        throw err;
      }
      // Aceptado: tambien se avisa ya quien es el chofer y la targa (si la oficina ya los eligio).
      if (tipo === "ACCETTATO") await sincronizza({ solicitudId: solicitud.id }, { forzar: true }).catch((err) => console.error("[collegamenti] aggiornamento:", err.message));
    })()
  );
