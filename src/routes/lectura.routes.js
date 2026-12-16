import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { upload } from "../middlewares/upload.js";
import { validate } from "../middlewares/validate.js";
import { confirmarLectura, estadoLecturas, leerFoto, probarConCombustible } from "../services/lectura.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { FINANCE_ROLES } from "../utils/financeAccess.js";

const lecturaSchema = z.object({
  tipo: z.enum(["MANCATO", "CARBURANTE", "OTRO"]),
  textoOcr: z.string().max(20000).optional(),
});
const idSchema = z.object({ id: z.string().uuid("Id invalido") });
const confirmarSchema = z.object({ final: z.record(z.union([z.string(), z.number(), z.null()])) });
const probarSchema = z.object({ limite: z.coerce.number().int().min(1).max(40).default(20) });

const router = Router();
router.use(authenticate);

// Foto de un comprobante -> datos propuestos para el formulario. No guarda el gasto: eso lo confirma la persona.
router.post(
  "/",
  authorize("CHOFER", ...FINANCE_ROLES),
  upload.single("foto"),
  validate(lecturaSchema),
  asyncHandler(async (req, res) => {
    res.status(201).json({ success: true, data: await leerFoto(req.user, req.body, req.file) });
  })
);

router.post(
  "/:id/confirmar",
  authorize("CHOFER", ...FINANCE_ROLES),
  validate(idSchema, "params"),
  validate(confirmarSchema),
  asyncHandler(async (req, res) => {
    await confirmarLectura(req.user, req.params.id, req.body.final);
    res.status(200).json({ success: true });
  })
);

router.get(
  "/estado",
  authorize("OWNER", "ADMIN"),
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, data: await estadoLecturas() });
  })
);

router.post(
  "/probar-combustible",
  authorize("OWNER", "ADMIN"),
  validate(probarSchema),
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, data: await probarConCombustible(req.body.limite) });
  })
);

export default router;
