import { guardarPruebaEntrega, pruebasPendientes } from "../services/pruebaEntrega.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";

export const get = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: { pendientes: await pruebasPendientes(req.user, req.params.id) } });
});
export const save = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await guardarPruebaEntrega(req.user, req.params.id, req.body, req.file) });
});
