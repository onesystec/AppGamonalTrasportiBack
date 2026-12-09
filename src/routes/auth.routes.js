import { Router } from "express";
import rateLimit from "express-rate-limit";
import {
  accesoDispositivoHandler,
  activarDispositivoHandler,
  changePassword,
  forgotPassword,
  gmnl,
  listarDispositivosHandler,
  login,
  me,
  resetPasswordHandler,
  revocarDispositivoHandler,
  sso,
} from "../controllers/auth.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { validate } from "../middlewares/validate.js";
import {
  accesoDispositivoSchema,
  activarDispositivoSchema,
  changePasswordSchema,
  dispositivoParamSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  ssoSchema,
} from "../validators/auth.validator.js";

const router = Router();

// El registro publico esta desactivado a proposito: las cuentas las crea la oficina (POST /api/users). Cualquier cuenta
// autoregistrada era un acceso al sistema sin que nadie lo aprobara.

// Un limitador por ruta (antes compartian un solo contador) y detras del proxy de Render la IP real llega por "trust proxy" (ver app.js).
const limiter = ({ windowMs = 15 * 60 * 1000, limit, keyGenerator, skipSuccessfulRequests = false }) =>
  rateLimit({
    windowMs,
    limit,
    keyGenerator,
    skipSuccessfulRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: "Demasiados intentos, intenta de nuevo mas tarde" },
  });

// Login: por IP (barrido de muchas cuentas) y por IP + correo (fuerza bruta contra una cuenta). Los logins correctos no cuentan.
const loginByIp = limiter({ limit: 40, skipSuccessfulRequests: true });
const loginByIpAndEmail = limiter({
  limit: 8,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${req.ip}|${String(req.body?.correoElectronico ?? "").trim().toLowerCase()}`,
});
const forgotLimiter = limiter({ limit: 10 });
const resetLimiter = limiter({ limit: 20 });
const ssoLimiter = limiter({ limit: 40 });
// Cambio de clave (ya con sesion): los intentos fallidos se cuentan por usuario, para no poder adivinar la clave actual con un token robado.
// Acceso con huella: por IP (el token es aleatorio de 256 bits, pero igual se corta el barrido). Activarlo pide la contrasena: mismo trato que el cambio de clave.
const accesoDispositivoLimiter = limiter({ limit: 30, skipSuccessfulRequests: true });
const activarDispositivoLimiter = limiter({ limit: 8, skipSuccessfulRequests: true, keyGenerator: (req) => `d:${(req.realUser ?? req.user)?.id ?? req.ip}` });
const changePasswordLimiter = limiter({ limit: 8, skipSuccessfulRequests: true, keyGenerator: (req) => `u:${(req.realUser ?? req.user)?.id ?? req.ip}` });

router.post("/login", loginByIp, validate(loginSchema), loginByIpAndEmail, login);
router.post("/sso", ssoLimiter, validate(ssoSchema), sso);
router.post("/gmnl", ssoLimiter, gmnl);
router.get("/me", authenticate, me);
router.post("/change-password", authenticate, changePasswordLimiter, validate(changePasswordSchema), changePassword);
// Acceso con huella / Face ID / PIN del dispositivo (ver services/dispositivoConfianza.service.js).
router.post("/dispositivo/acceso", accesoDispositivoLimiter, validate(accesoDispositivoSchema), accesoDispositivoHandler);
router.get("/dispositivos", authenticate, listarDispositivosHandler);
router.post("/dispositivos", authenticate, activarDispositivoLimiter, validate(activarDispositivoSchema), activarDispositivoHandler);
router.delete("/dispositivos/:dispositivoId", authenticate, validate(dispositivoParamSchema, "params"), revocarDispositivoHandler);
router.post("/forgot-password", forgotLimiter, validate(forgotPasswordSchema), forgotPassword);
router.post("/reset-password", resetLimiter, validate(resetPasswordSchema), resetPasswordHandler);

export default router;
