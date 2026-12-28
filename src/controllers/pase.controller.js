import * as pases from "../services/pasePaquete.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const responder = (fn, status = 200) =>
  asyncHandler(async (req, res) => {
    res.status(status).json({ success: true, data: (await fn(req)) ?? null });
  });

export const entrantes = responder(async (req) => ({ items: await pases.pasesParaMi(req.user) }));
export const choferes = responder(async (req) => ({ items: await pases.choferesParaPase(req.user) }));
export const lugar = responder((req) => pases.lugarDesdeGps(req.body));
export const crear = responder((req) => pases.crearPase(req.user, req.body), 201);
export const vigente = responder((req) => pases.paseVigente(req.user, req.params.id));
export const estado = responder((req) => pases.estadoDelPase(req.user, req.params.id));
export const cancelar = responder((req) => pases.cancelarPase(req.user, req.params.id));
export const consultar = responder((req) => pases.consultarPase(req.user, req.body));
export const recibir = responder((req) => pases.recibirPase(req.user, req.body), 201);
