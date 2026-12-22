import { Router } from "express";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { validate } from "../middlewares/validate.js";
import { guardarVehiculosDeApp, guardarVehiculosDeUsuario, listarVehiculosPorCliente } from "../services/vehiculosCliente.service.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { vehiculosClienteParamSchema, vehiculosClienteSchema } from "../validators/vehiculosCliente.validator.js";

// Que vehiculos ve cada cliente y cada app conectada: Owner y Admin/Responsables.
const router = Router();
router.use(authenticate, authorize("OWNER", "ADMIN"));

const ok = (res, data) => res.status(200).json({ success: true, data });
const valida = [validate(vehiculosClienteParamSchema, "params"), validate(vehiculosClienteSchema)];

router.get("/", asyncHandler(async (_req, res) => ok(res, await listarVehiculosPorCliente())));
router.put("/usuarios/:id", ...valida, asyncHandler(async (req, res) => ok(res, await guardarVehiculosDeUsuario(req.params.id, req.body.vehiculos))));
router.put("/apps/:id", ...valida, asyncHandler(async (req, res) => ok(res, await guardarVehiculosDeApp(req.params.id, req.body.vehiculos))));

export default router;
