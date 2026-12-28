import rateLimit from "express-rate-limit";
import { Router } from "express";
import { cancelar, choferes, consultar, crear, entrantes, estado, lugar, recibir, vigente } from "../controllers/pase.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { validate } from "../middlewares/validate.js";
import { consultarPaseSchema, crearPaseSchema, gpsSchema, paseIdSchema, recibirPaseSchema } from "../validators/pase.validator.js";

const router = Router();

// Solo choferes (o un responsable en modo chofer): la oficina carga los traspasos desde el servicio.
router.use(authenticate, authorize("CHOFER"));

// Los codigos son de 6 numeros: se limita cuantos puede probar cada chofer para que no se puedan adivinar.
const porChofer = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  keyGenerator: (req) => req.user.id,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Demasiados intentos, espera unos minutos" },
});

router.get("/", entrantes);
router.get("/choferes", choferes);
router.post("/lugar", validate(gpsSchema), lugar);
router.post("/", validate(crearPaseSchema), crear);
router.post("/consultar", porChofer, validate(consultarPaseSchema), consultar);
router.post("/recibir", porChofer, validate(recibirPaseSchema), recibir);
router.get("/servicio/:id", validate(paseIdSchema, "params"), vigente);
router.get("/:id", validate(paseIdSchema, "params"), estado);
router.delete("/:id", validate(paseIdSchema, "params"), cancelar);

export default router;
