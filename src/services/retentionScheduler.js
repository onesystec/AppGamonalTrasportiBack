import { riprovaArriviStimati, riprovaProveDiConsegna } from "./collegamentoInvio.service.js";
import { env } from "../config/env.js";
import { deleteParadasOlderThan } from "../models/parada.model.js";
import { cleanupExpiredRecordFiles } from "./recordFile.service.js";
import { advancePendingToEnCamino, calcularProximaRevision, hayQueConsultar, proximoAutoEnCamino } from "./estadoAutomatico.service.js";
import { getCacheVersion } from "../utils/responseCache.js";
import { remindDriversOfFaltantes } from "./faltantes.service.js";
import { runSeguimientoAlerts } from "./seguimiento.service.js";
import { loadPendingAreaCEntries, processAreaCReminders } from "./areaCAvisos.service.js";
import { loadPendingMemorandums, processMemorandumReminders } from "./memorandumAvisos.service.js";
import { runAreaCMonitor } from "./vehicle.service.js";
import { syncAllVehiclesKm } from "./vehicleKm.service.js";
import { enPausa, parsePausa } from "../utils/pausaNocturna.js";
import { tickInformeSemanal } from "./informeSemanal.service.js";
import { tickInformeDiario } from "./informeDiario.service.js";

// Limpieza diaria de fotos de comprobante vencidas (ver RECORD_FILE_RETENTION_DAYS).
// Antes los jobs de limpieza dependian de un scheduler externo porque Render free se
// apagaba solo; en un plan pago el proceso queda siempre arriba, asi que alcanza con un
// timer en memoria. Revisa cada hora y corre una sola vez al dia, a las 12:00 de Roma
// (horario en que la base suele estar despierta de todas formas, para no despertar Neon
// solo por esto). Si el proceso se reinicia, simplemente corre en la proxima ventana:
// el borrado es idempotente.
const CHECK_EVERY_MS = 60 * 60 * 1000;
const RUN_HOUR_ROME = 12;
const MIN_GAP_MS = 20 * 60 * 60 * 1000;

const romeHour = () =>
  Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Rome", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date())
      .find((p) => p.type === "hour")?.value
  );

export const startRetentionScheduler = () => {
  // En desarrollo se comparte la misma base y el mismo bucket R2 que produccion: no
  // corre solo, para que un servidor local no borre nada por su cuenta.
  if (env.NODE_ENV !== "production") return;

  let lastRunAt = 0;

  const tick = async () => {
    if (romeHour() !== RUN_HOUR_ROME) return;
    if (Date.now() - lastRunAt < MIN_GAP_MS) return;
    lastRunAt = Date.now();

    try {
      const result = await cleanupExpiredRecordFiles();
      if (result.deletedCount > 0 || result.failedCount > 0) {
        console.log(
          `[retencion] fotos de comprobante vencidas: ${result.deletedCount} borradas, ${result.failedCount} con error`
        );
      }
    } catch (err) {
      console.error("[retencion] fallo la limpieza de fotos vencidas:", err.message);
    }

    try {
      const cutoff = new Date(Date.now() - env.PARADA_RETENTION_DAYS * 24 * 60 * 60 * 1000);
      const { count } = await deleteParadasOlderThan(cutoff);
      if (count > 0) console.log(`[retencion] paradas de vehiculo viejas borradas: ${count}`);
    } catch (err) {
      console.error("[retencion] fallo la limpieza de paradas:", err.message);
    }
  };

  setInterval(tick, CHECK_EVERY_MS).unref();
};

// Aviso diario a los choferes con registros sin sustentar (peajes o carburante de servicios que terminaron hace mas de
// un dia): cuantos les faltan y que pueden haber descuentos en el pago mensual. Una vez al dia, a las 12:00 de Roma. Como
// la limpieza, no corre en desarrollo para no mandar avisos reales desde un servidor local.
export const startFaltantesReminder = () => {
  if (env.NODE_ENV !== "production") return;

  let lastRunAt = 0;

  const tick = async () => {
    if (romeHour() !== RUN_HOUR_ROME) return;
    if (Date.now() - lastRunAt < MIN_GAP_MS) return;
    lastRunAt = Date.now();
    try {
      const result = await remindDriversOfFaltantes();
      if (result.choferes > 0) {
        console.log(`[faltantes] avisos enviados: ${result.choferes} choferes, ${result.registros} registros sin sustentar`);
      }
    } catch (err) {
      console.error("[faltantes] fallo el recordatorio:", err.message);
    }
  };

  setInterval(tick, CHECK_EVERY_MS).unref();
};

// Seguimiento en vivo: cada 2 minutos (de 05:00 a 23:00 de Roma) revisa los servicios en camino y avisa por push si alguno no
// tiene GPS o supera su ETA, aunque nadie tenga el mapa abierto. Solo en produccion, como los demas, y se apaga con
// SEGUIMIENTO_MONITOR_ENABLED=false.
export const startSeguimientoMonitor = () => {
  if (env.NODE_ENV !== "production" || !env.SEGUIMIENTO_MONITOR_ENABLED) return;
  const tick = () => {
    const hour = romeHour();
    if (hour < 5 || hour >= 23) return;
    runSeguimientoAlerts().catch(() => {});
  };
  setInterval(tick, 2 * 60 * 1000).unref();
};

// Pendiente -> En camino: pasados AUTO_EN_CAMINO_MIN minutos de la hora de retiro (ver estadoAutomatico.service.js). Corre una vez al
// arrancar (se pone al dia si el servidor estaba dormido) y luego cada minuto, salvo en la pausa nocturna (AUTO_EN_CAMINO_PAUSA): cada
// consulta mantiene despierta a Neon 5 minutos, y de noche no sale ningun servicio. Al terminar la pausa, el primer minuto se pone al dia
// con lo que haya salido (mira las ultimas 24 h). Solo en produccion, como los demas, para que un servidor local no cambie estados de la
// base compartida.
export const startAutoEnCamino = () => {
  if (env.NODE_ENV !== "production" || !(env.AUTO_EN_CAMINO_MIN > 0)) return;
  const pausa = parsePausa(env.AUTO_EN_CAMINO_PAUSA);
  // Se recuerda cuando vence el siguiente servicio: hasta entonces (o hasta que se escriba algo en los servicios) no se consulta la base y Neon puede dormir.
  let proxima = null;
  const tick = async ({ ignorarPausa = false } = {}) => {
    if (!ignorarPausa && enPausa(pausa)) return;
    const ahora = Date.now();
    const version = getCacheVersion();
    if (!ignorarPausa && !hayQueConsultar({ proxima, version, ahora })) return;
    try {
      const count = await advancePendingToEnCamino(ahora);
      if (count > 0) console.log(`[estado] ${count} servicio(s) pasaron a "En camino" (retiro hace mas de ${env.AUTO_EN_CAMINO_MIN} min)`);
      proxima = calcularProximaRevision({ vence: await proximoAutoEnCamino(ahora), version, ahora });
    } catch (err) {
      proxima = null;
      console.error("[estado] no se pudo pasar servicios a En camino:", err.message);
    }
  };
  if (pausa) console.log(`[estado] "En camino" automatico en pausa de ${env.AUTO_EN_CAMINO_PAUSA} (hora de Roma) para que la base pueda dormir`);
  void tick({ ignorarPausa: true });
  setInterval(() => void tick(), 60 * 1000).unref();
};

// Km por GPS de los vehiculos con tagliando cargado (ver vehicleKm.service.js): cada hora pone al dia el total de cada uno (los dias ya cerrados no se
// vuelven a pedir, asi que casi siempre es una sola consulta por vehiculo, la de hoy). Con la misma pausa de noche que "En camino" para que la base
// pueda dormir. Solo en produccion.
export const startKmGpsSync = () => {
  if (env.NODE_ENV !== "production") return;
  const pausa = parsePausa(env.AUTO_EN_CAMINO_PAUSA);
  const tick = async () => {
    if (enPausa(pausa)) return;
    try {
      const result = await syncAllVehiclesKm();
      const pendientes = result.filter((r) => r.pendientes > 0).length;
      if (result.length > 0) console.log(`[km-gps] ${result.length} vehiculo(s) al dia${pendientes ? `, ${pendientes} con dias pendientes` : ""}`);
    } catch (err) {
      console.error("[km-gps] fallo la vuelta:", err.message);
    }
  };
  setTimeout(() => void tick(), 3 * 60 * 1000).unref();
  setInterval(() => void tick(), 60 * 60 * 1000).unref();
};

// Area C sin autorizacion (ver areaCAvisos.service.js). Dos tareas:
//  - Deteccion: cada 3 minutos (solo lunes a viernes de 07:30 a 19:30, cuando el Area C cobra) mira la posicion de la flota, para que el
//    aviso salga aunque nadie tenga el mapa abierto. Se apaga con AREA_C_MONITOR_ENABLED=false.
//  - Recordatorios: cada 5 minutos revisa en memoria si toca insistir con alguna entrada sin pagar; solo consulta la base cuando hay un
//    push que enviar. Al arrancar carga las entradas sin pagar.
// Solo en produccion, como los demas.
export const startAreaCAvisos = () => {
  if (env.NODE_ENV !== "production") return;
  void loadPendingAreaCEntries().catch((err) => console.error("[area-c] no se pudieron cargar las entradas sin pagar:", err.message));
  setInterval(() => void processAreaCReminders().catch((err) => console.error("[area-c] fallo el recordatorio:", err.message)), 5 * 60 * 1000).unref();
  if (!env.AREA_C_MONITOR_ENABLED) return;
  setInterval(() => void runAreaCMonitor().catch((err) => console.error("[area-c] fallo la deteccion:", err.message)), 3 * 60 * 1000).unref();
};

// Informe semanal de flota por correo (ver informeSemanal.service.js): cada 10 minutos mira si ya es sabado a la hora configurada
// (hora de Roma) y si el informe de la semana cerrada no salio todavia; la marca de enviado vive en la base, asi que un reinicio no
// lo repite. Fuera del sabado/domingo no consulta la base. Solo en produccion, como los demas.
export const startInformeSemanal = () => {
  if (env.NODE_ENV !== "production" || !env.INFORME_SEMANAL_ENABLED) return;
  const tick = () => void tickInformeSemanal().catch((err) => console.error("[informe-semanal] fallo el envio:", err.message));
  setTimeout(tick, 2 * 60 * 1000).unref();
  setInterval(tick, 10 * 60 * 1000).unref();
};

// Informe diario de vencimientos (ver informeDiario.service.js): cada 10 minutos mira si ya paso la hora configurada (hora de Roma)
// y si el informe de hoy no salio todavia; la marca vive en la base, asi que un reinicio no lo repite. Solo en produccion.
export const startInformeDiario = () => {
  if (env.NODE_ENV !== "production" || !env.INFORME_DIARIO_ENABLED) return;
  const tick = () => void tickInformeDiario().catch((err) => console.error("[informe-diario] fallo el envio:", err.message));
  setTimeout(tick, 60 * 1000).unref();
  setInterval(tick, 10 * 60 * 1000).unref();
};

// Recordatorios de memorandums sin confirmar (ver memorandumAvisos.service.js): cada 10 minutos revisa en memoria si toca insistir con alguien;
// solo consulta la base cuando hay un push que enviar. Al arrancar carga los pendientes. Solo en produccion, como los demas.
export const startMemorandumReminders = () => {
  if (env.NODE_ENV !== "production") return;
  void loadPendingMemorandums().catch((err) => console.error("[memorandum] no se pudieron cargar los pendientes:", err.message));
  setInterval(() => void processMemorandumReminders().catch((err) => console.error("[memorandum] fallo el recordatorio:", err.message)), 10 * 60 * 1000).unref();
};

// Nombres de quien recibio que la app conectada todavia no tiene: se reintentan cada 5 minutos.
export const startProveDiConsegna = () => {
  if (env.NODE_ENV !== "production") return;
  setInterval(() => void riprovaProveDiConsegna().catch((err) => console.error("[collegamenti] prove di consegna:", err.message)), 5 * 60 * 1000).unref();
  setInterval(() => void riprovaArriviStimati().catch((err) => console.error("[collegamenti] arrivi stimati:", err.message)), 5 * 60 * 1000).unref();
};

