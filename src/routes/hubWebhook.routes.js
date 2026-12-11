import { Router } from "express";
import { env } from "../config/env.js";
import { verifyHubSignature } from "../utils/hubEvents.js";
import { hubSyncActivo, sincronizarConHub } from "../services/hubSync.service.js";
import { atenderClaveDeGmnl } from "../services/hubPersonal.service.js";

const router = Router();

// Webhook que manda el hub GMNL Logistic (ver docs del hub, seccion "Propagacion"). Solo se acepta si trae la firma correcta
// (HUB_WEBHOOK_KEY) y esta dentro de los 5 minutos. POR AHORA SOLO SE REGISTRA: no cambia ningun dato de esta app (cada app
// decide si aplica un cambio; aplicarlo necesita relacionar los ids de las dos apps). Responde 200 para que el hub lo de por entregado.
router.post("/", async (req, res) => {
  if (!env.HUB_WEBHOOK_KEY) return res.status(503).json({ success: false, message: "El webhook del hub no esta configurado" });
  const check = verifyHubSignature(env.HUB_WEBHOOK_KEY, req.headers["x-gmnl-timestamp"], req.headers["x-gmnl-signature"], req.rawBody?.toString("utf8"));
  if (!check.ok) return res.status(401).json({ success: false, message: "Firma invalida", motivo: check.motivo });
  const evento = req.body?.evento;
  console.info(`[hub] webhook recibido: ${evento?.accion} ${evento?.entidad} ${evento?.entidadId} (de ${evento?.app}, por ${evento?.usuario ?? "?"}${evento?.detalles?.motivo ? `, ${evento.detalles.motivo}` : ""})`);
  // Contrasena nueva creada en GMNL: se aplica ya y se mandan los datos de acceso al responsable elegido (la clave no se registra).
  if (evento?.detalles?.motivo === "clave_app") {
    if (!hubSyncActivo()) return res.status(200).json({ success: true, correo: false, motivo: "la sincronizacion con GMNL no esta encendida en Express" });
    try {
      const r = await atenderClaveDeGmnl({ ...evento.detalles, usuario: evento.usuario });
      return res.status(200).json({ success: true, ...r });
    } catch (e) {
      console.warn(`[hub] no se pudo atender la contrasena de GMNL (${e.message})`);
      return res.status(200).json({ success: true, correo: false, motivo: "error en Express" });
    }
  }
  // Un aviso del hub = hay cambios en el hub: se vuelve a leer lo suyo (sin esperar a los 15 min). El hub es el maestro; aqui solo se
  // crean, actualizan y archivan vehiculos segun el hub (ver hubSync.service.js). Sin HUB_SYNC=1 solo se registra, como antes.
  if (!hubSyncActivo()) return res.status(200).json({ success: true, aplicado: false, motivo: "solo se registra" });
  void sincronizarConHub();
  return res.status(200).json({ success: true, aplicado: true, motivo: "sincronizacion lanzada" });
});

export default router;
