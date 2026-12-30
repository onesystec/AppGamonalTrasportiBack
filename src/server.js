import app from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./config/prisma.js";
import { healCrossedAssignments } from "./services/assignmentRematch.service.js";
import { recalcularCircuitosBase } from "./services/circuitoBase.service.js";
import { ensureKmhPago } from "./services/velocidadPago.service.js";
import { convertirPendientesDirectos } from "./services/servicioDirecto.service.js";
import { convertirSolicitudesConectadasPendientes } from "./services/collegamento.service.js";
import { rellenarCodigosExtra } from "./services/codigosExtra.service.js";
import { corregirEtaGiros, rellenarParadasGiro } from "./services/giro.service.js";
import { startHubSync } from "./services/hubSync.service.js";
import { startPeajesAutomaticos } from "./services/peajesBackfill.service.js";
import { logMemoryNow, startMemoryMonitor } from "./utils/memoryMonitor.js";
import { startAreaCAvisos, startAutoEnCamino, startFaltantesReminder, startInformeDiario, startInformeSemanal, startKmGpsSync, startMemorandumReminders, startProveDiConsegna, startRetentionScheduler, startSeguimientoMonitor } from "./services/retentionScheduler.js";

// Velocidades de pago por chofer en memoria desde el arranque (si falla, se vuelve a intentar en cada consulta de pagos).
void ensureKmhPago();

const server = app.listen(env.PORT, () => {
  console.log(`RegistrosGTBack escuchando en el puerto ${env.PORT} (${env.NODE_ENV})`);
});

if (env.NODE_ENV === "production") startMemoryMonitor();
startRetentionScheduler();
startFaltantesReminder();
startSeguimientoMonitor();
startProveDiConsegna();
startAutoEnCamino();
startKmGpsSync();
startAreaCAvisos();
startMemorandumReminders();
startInformeSemanal();
startInformeDiario();
startHubSync();
// Peajes de los servicios anteriores: se completan solos al arrancar y cada 6 horas (el boton del tarifario ya no es necesario).
if (env.NODE_ENV === "production") startPeajesAutomaticos();
// Solicitudes pendientes de empresas con servicios directos: pasan al Registro una vez al arrancar.
setTimeout(() => void convertirPendientesDirectos().catch((err) => console.error("[servicio-directo] fallo la conversion:", err.message)), 20000);
// Solicitudes de apps conectadas (App Piazza) que quedaron pendientes: pasan al Registro una vez al arrancar.
setTimeout(() => void convertirSolicitudesConectadasPendientes().catch((err) => console.error("[collegamenti] fallo la conversion:", err.message)), 25000).unref();
// Extra Piazza con codigo inventado cuyo texto traia el codigo: se corrigen al arrancar.
if (env.NODE_ENV === "production") setTimeout(() => void rellenarCodigosExtra().catch((err) => console.error("[codigos-extra] fallo la correccion:", err.message)), 30 * 1000).unref();
// Giros pendientes creados con la sola parada "Giro (N tappe)": se les ponen las paradas de su texto.
if (env.NODE_ENV === "production") setTimeout(() => void rellenarParadasGiro().catch((err) => console.error("[giros] fallo la correccion:", err.message)), 40 * 1000).unref();
// Giros pendientes con la hora de salida como ETA: se les pone la hora limite de su ultima parada.
if (env.NODE_ENV === "production") setTimeout(() => void corregirEtaGiros().catch((err) => console.error("[giros] fallo la correccion de ETA:", err.message)), 50 * 1000).unref();
// Peajes y cargas de combustible que quedaron asignados al servicio de otra targa (ver findCandidateServices): se corrigen una vez al arrancar.
if (env.NODE_ENV === "production") setTimeout(() => void healCrossedAssignments().catch((err) => console.error("[asignaciones] fallo la correccion:", err.message)), 20 * 1000).unref();

// Circuito estandar (base de pago) de los servicios que se calcularon evitando peajes por la declaracion del chofer: se recalcula una vez al arrancar.
if (env.NODE_ENV === "production") setTimeout(() => void recalcularCircuitosBase().catch((err) => console.error("[circuito-base] fallo el recalculo:", err.message)), 60 * 1000).unref();

const shutdown = async (signal) => {
  console.log(`\n${signal} recibido, cerrando servidor...`);
  if (env.NODE_ENV === "production") logMemoryNow("al cerrar");
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
