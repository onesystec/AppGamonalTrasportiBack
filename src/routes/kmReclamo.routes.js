import { Router } from "express";
import { aprobar, declarar, listar, mios, rechazar } from "../controllers/kmReclamo.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { validate } from "../middlewares/validate.js";
import { aprobarKmSchema, declararKmSchema, idParamSchema, listKmQuerySchema, rechazarKmSchema } from "../validators/record.validator.js";

const router = Router();

router.use(authenticate);

// Revision: solo Admin y Responsables. Declarar: el chofer del servicio (o quien lo manejo).
router.get("/", authorize("OWNER", "ADMIN"), validate(listKmQuerySchema, "query"), listar);
router.get("/mios", mios);
router.post("/:id/declarar", validate(idParamSchema, "params"), validate(declararKmSchema), declarar);
router.post("/:id/aprobar", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), validate(aprobarKmSchema), aprobar);
router.post("/:id/rechazar", authorize("OWNER", "ADMIN"), validate(idParamSchema, "params"), validate(rechazarKmSchema), rechazar);

export default router;
