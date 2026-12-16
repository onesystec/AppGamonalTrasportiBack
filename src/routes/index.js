import { Router } from "express";
import appRoutes from "./app.routes.js";
import hubWebhookRoutes from "./hubWebhook.routes.js";
import authRoutes from "./auth.routes.js";
import bustaPagaRoutes from "./bustaPaga.routes.js";
import memorandumRoutes from "./memorandum.routes.js";
import { rrhhGate } from "../middlewares/rrhhGate.js";
import { clienteGate } from "../middlewares/clienteGate.js";
import clienteRoutes from "./cliente.routes.js";
import clientRoutes from "./client.routes.js";
import collegamentoRoutes, { pubblico as collegamentoPubblico } from "./collegamento.routes.js";
import combustibleRoutes from "./combustible.routes.js";
import documentRoutes from "./document.routes.js";
import fileRoutes from "./file.routes.js";
import cronologiaVehicularRoutes from "./cronologiaVehicular.routes.js";
import finanzasRoutes from "./finanzas.routes.js";
import gpsRoutes from "./gps.routes.js";
import integracionOnesystecRoutes from "./integracionOnesystec.routes.js";
import horasRoutes from "./horas.routes.js";
import permisoRoutes from "./permiso.routes.js";
import paradaRoutes from "./parada.routes.js";
import peajeRoutes from "./peaje.routes.js";
import mancatoRoutes from "./mancato.routes.js";
import sollecitoRoutes from "./sollecito.routes.js";
import cambiosRoutes from "./cambios.routes.js";
import solicitudRoutes from "./solicitud.routes.js";
import metaRoutes from "./meta.routes.js";
import multaRoutes from "./multa.routes.js";
import notificacionRoutes from "./notificacion.routes.js";
import recordRoutes from "./record.routes.js";
import seguimientoRoutes from "./seguimiento.routes.js";
import trabajoAdicionalRoutes from "./trabajoAdicional.routes.js";
import otroGastoRoutes from "./otroGasto.routes.js";
import disponibilidadRoutes from "./disponibilidad.routes.js";
import telegramRoutes from "./telegram.routes.js";
import userRoutes from "./user.routes.js";
import vehicleRoutes from "./vehicle.routes.js";
import vencimientosRoutes from "./vencimientos.routes.js";
import lecturaRoutes from "./lectura.routes.js";

const router = Router();

// API publica de las apps conectadas (App Piazza): servidor a servidor, con su propio token y limitador. Va antes de cualquier puerta o sesion.
router.use("/collegamenti/pubblico", collegamentoPubblico);

// Recursos Humanos solo entra a lo suyo, decidido aca y no ruta por ruta (ver middlewares/rrhhGate.js).
router.use(rrhhGate);
// Lo mismo para los usuarios de empresas cliente (ver middlewares/clienteGate.js).
router.use(clienteGate);

router.use("/app", appRoutes);
router.use("/collegamenti", collegamentoRoutes);
router.use("/notificaciones", notificacionRoutes);
router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/documents", documentRoutes);
router.use("/vehiculos", vehicleRoutes);
router.use("/vencimientos", vencimientosRoutes);
router.use("/cliente", clienteRoutes);
router.use("/clients", clientRoutes);
router.use("/records", recordRoutes);
router.use("/seguimiento", seguimientoRoutes);
router.use("/files", fileRoutes);
router.use("/mancato-pagamentos", mancatoRoutes);
router.use("/solleciti", sollecitoRoutes);
router.use("/solicitudes", solicitudRoutes);
router.use("/cambios", cambiosRoutes);
router.use("/multas", multaRoutes);
router.use("/metas", metaRoutes);
router.use("/busta-paga", bustaPagaRoutes);
router.use("/memorandums", memorandumRoutes);
router.use("/combustible", combustibleRoutes);
router.use("/cronologia-vehicular", cronologiaVehicularRoutes);
router.use("/finanzas", finanzasRoutes);
router.use("/gps", gpsRoutes);
router.use("/horas", horasRoutes);
router.use("/paradas", paradaRoutes);
router.use("/peajes", peajeRoutes);
router.use("/permisos", permisoRoutes);
router.use("/trabajos-adicionales", trabajoAdicionalRoutes);
router.use("/otros-gastos", otroGastoRoutes);
router.use("/lecturas", lecturaRoutes);
router.use("/disponibilidad", disponibilidadRoutes);
router.use("/telegram", telegramRoutes);
router.use("/integraciones/onesystec", integracionOnesystecRoutes);
router.use("/integraciones/hub/webhook", hubWebhookRoutes);

export default router;
