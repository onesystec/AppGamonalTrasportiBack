import { FINANCE_ROLES } from "../utils/financeAccess.js";
import { Router } from "express";
import { alerts, create, exportInforme, getById, list, listMine, remove, sendToDriver, stats, suggestDriver, suggestForMulta, suggestForMultas, summary, update, uploadMyComprobante } from "../controllers/multa.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { upload } from "../middlewares/upload.js";
import { validate } from "../middlewares/validate.js";
import {
  createMultaSchema,
  exportMultasQuerySchema,
  idParamSchema,
  listMultasQuerySchema,
  sendMultaSchema,
  statsMultasQuerySchema,
  suggestDriverQuerySchema,
  suggestManyQuerySchema,
  summaryMultasQuerySchema,
  updateMultaSchema,
} from "../validators/multa.validator.js";

const router = Router();

router.use(authenticate);

// El chofer solo ve las multas que la oficina le envio ("Enviar al chofer") y puede subir el comprobante de las que paga el.
router.get("/mias", listMine);
// El chofer sube el comprobante de una multa que paga el mismo; la oficina lo confirma.
router.post("/:id/comprobante-chofer", validate(idParamSchema, "params"), upload.single("comprobante"), uploadMyComprobante);

// Todo lo demas es de la oficina.
router.use(authorize(...FINANCE_ROLES));

// Foto o PDF de la multa y comprobante de pago: un archivo cada uno (imagen o PDF).
const uploadFiles = upload.fields([
  { name: "multa", maxCount: 1 },
  { name: "comprobante", maxCount: 1 },
]);

// Cargar, editar y borrar es solo de la oficina (se controla en el servicio); el chofer
// solo puede ver las suyas.
router.post("/", uploadFiles, validate(createMultaSchema), create);

router.get("/", validate(listMultasQuerySchema, "query"), list);

// Antes de "/:id" para que Express no lo tome como un id.
router.get("/summary", validate(summaryMultasQuerySchema, "query"), summary);
router.get("/stats", validate(statsMultasQuerySchema, "query"), stats);
router.get("/export", validate(exportMultasQuerySchema, "query"), exportInforme);

// Campanita (OWNER/ADMIN y chofer, cada uno ve lo suyo) y sugerencia de chofer (oficina).
router.get("/alertas", alerts);
router.get("/sugerencia-chofer", validate(suggestDriverQuerySchema, "query"), suggestDriver);

router.get("/sugerencias", validate(suggestManyQuerySchema, "query"), suggestForMultas);

router.get("/:id", validate(idParamSchema, "params"), getById);
router.get("/:id/sugerencia", validate(idParamSchema, "params"), suggestForMulta);

router.patch("/:id", validate(idParamSchema, "params"), uploadFiles, validate(updateMultaSchema), update);

// Enviar la multa (con su PDF) al chofer, o retirarla con { enviar: false }.
router.post("/:id/enviar-chofer", validate(idParamSchema, "params"), validate(sendMultaSchema), sendToDriver);

router.delete("/:id", validate(idParamSchema, "params"), remove);

export default router;
