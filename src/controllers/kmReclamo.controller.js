import {
  aprobarReclamoForActor,
  declararKmForActor,
  listReclamosForActor,
  misReclamosForActor,
  rechazarReclamoForActor,
} from "../services/kmReclamo.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";

export const listar = asyncHandler(async (req, res) => {
  const items = await listReclamosForActor(req.user, req.query);
  res.status(200).json({ success: true, data: { items } });
});

export const mios = asyncHandler(async (req, res) => {
  const items = await misReclamosForActor(req.user);
  res.status(200).json({ success: true, data: { items } });
});

export const declarar = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await declararKmForActor(req.user, req.params.id, req.body) });
});

export const aprobar = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await aprobarReclamoForActor(req.user, req.params.id, req.body) });
});

export const rechazar = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await rechazarReclamoForActor(req.user, req.params.id, req.body) });
});
