import { Response, Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { asyncHandler } from "../lib/asyncHandler";
import { requireAuth } from "./auth.middleware";
import {
  changeOwnPassword,
  completeEnrollment,
  completeLoginWithCode,
  countRemainingBackupCodes,
  InvalidCodeError,
  InvalidCredentialsError,
  InvalidMfaChallengeError,
  logout,
  recoverPassword,
  regenerateBackupCodes,
  startLogin,
} from "./auth.service";

export const authRouter = Router();

// Límite propio para todo lo que acepta contraseñas o códigos, mucho más
// estricto que el global: frena fuerza bruta sobre los 6 dígitos.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Demasiados intentos. Espera unos minutos e intenta de nuevo." },
});

const CHALLENGE_EXPIRED = "La verificación expiró o superó el número de intentos. Inicia sesión de nuevo.";
const INVALID_CODE = "Código incorrecto";

/** Errores comunes del segundo paso → respuesta HTTP. Devuelve false si no lo manejó. */
function handleMfaError(err: unknown, res: Response): boolean {
  if (err instanceof InvalidMfaChallengeError) {
    res.status(401).json({ error: CHALLENGE_EXPIRED, code: "MFA_CHALLENGE_EXPIRED" });
    return true;
  }
  if (err instanceof InvalidCodeError) {
    res.status(401).json({ error: INVALID_CODE });
    return true;
  }
  return false;
}

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  // La extensión del SRI tiene su propia sesión (ver SessionClient).
  client: z.enum(["web", "extension"]).default("web"),
});

/**
 * Paso 1. No devuelve sesión: responde `totp_required` (pedir código) o
 * `enrollment_required` (mostrar QR para vincular el autenticador), junto
 * con un `mfaToken` de 5 minutos para el paso 2.
 */
authRouter.post(
  "/login",
  authLimiter,
  asyncHandler(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "email y password son requeridos" });
      return;
    }

    try {
      res.json(await startLogin(parsed.data.email, parsed.data.password, parsed.data.client));
    } catch (err) {
      if (err instanceof InvalidCredentialsError) {
        res.status(401).json({ error: "Credenciales inválidas" });
        return;
      }
      throw err;
    }
  })
);

const codeSchema = z.object({
  mfaToken: z.string().min(1),
  code: z.string().trim().min(6).max(20),
});

/** Paso 2 (usuario con autenticador ya vinculado): código de 6 dígitos o de respaldo. */
authRouter.post(
  "/login/verify",
  authLimiter,
  asyncHandler(async (req, res) => {
    const parsed = codeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Ingresa el código" });
      return;
    }
    try {
      res.json(await completeLoginWithCode(parsed.data.mfaToken, parsed.data.code));
    } catch (err) {
      if (!handleMfaError(err, res)) throw err;
    }
  })
);

/** Paso 2 (primer login): confirma el QR escaneado. Devuelve la sesión y los códigos de respaldo (única vez). */
authRouter.post(
  "/login/enroll",
  authLimiter,
  asyncHandler(async (req, res) => {
    const parsed = codeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Ingresa el código de 6 dígitos" });
      return;
    }
    try {
      res.json(await completeEnrollment(parsed.data.mfaToken, parsed.data.code));
    } catch (err) {
      if (!handleMfaError(err, res)) throw err;
    }
  })
);

const recoverSchema = z.object({
  email: z.string().trim().email(),
  code: z.string().trim().min(6).max(20),
  newPassword: z.string().min(8, "La contraseña debe tener al menos 8 caracteres"),
});

/** "Olvidé mi contraseña": correo + código del autenticador (o de respaldo) + contraseña nueva. */
authRouter.post(
  "/recover",
  authLimiter,
  asyncHandler(async (req, res) => {
    const parsed = recoverSchema.safeParse(req.body);
    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors;
      res.status(400).json({ error: fields.newPassword?.[0] ?? "Completa correo, código y contraseña nueva" });
      return;
    }
    try {
      await recoverPassword(parsed.data.email, parsed.data.code, parsed.data.newPassword);
      res.status(204).end();
    } catch (err) {
      if (err instanceof InvalidCredentialsError) {
        res.status(401).json({ error: "Correo o código incorrecto" });
        return;
      }
      throw err;
    }
  })
);

/** Revoca la sesión actual en BD — a partir de este momento el token deja de servir, no espera a expirar solo. */
authRouter.post(
  "/logout",
  requireAuth,
  asyncHandler(async (req, res) => {
    await logout(req.authToken!);
    res.status(204).end();
  })
);

/** Para rehidratar la sesión al recargar la página sin volver a pedir login. */
authRouter.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(req.user);
  })
);

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, "La contraseña debe tener al menos 8 caracteres"),
  code: z.string().trim().min(6).max(20),
});

/** Cualquier usuario logueado cambia su propia contraseña — requiere la actual y un código del autenticador. */
authRouter.patch(
  "/password",
  requireAuth,
  authLimiter,
  asyncHandler(async (req, res) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten().fieldErrors });
      return;
    }

    try {
      await changeOwnPassword(req.user!.id, parsed.data.currentPassword, parsed.data.newPassword, parsed.data.code);
      res.status(204).end();
    } catch (err) {
      if (err instanceof InvalidCredentialsError) {
        res.status(401).json({ error: "La contraseña actual no es correcta" });
        return;
      }
      if (err instanceof InvalidCodeError) {
        res.status(401).json({ error: "El código del autenticador no es correcto" });
        return;
      }
      throw err;
    }
  })
);

/** Cuántos códigos de respaldo le quedan al usuario (para avisarle en "Mi cuenta"). */
authRouter.get(
  "/backup-codes",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ remaining: await countRemainingBackupCodes(req.user!.id) });
  })
);

/** Genera un juego nuevo de códigos de respaldo; los anteriores dejan de servir. */
authRouter.post(
  "/backup-codes",
  requireAuth,
  authLimiter,
  asyncHandler(async (req, res) => {
    const parsed = z.object({ code: z.string().trim().min(6).max(20) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Ingresa el código de 6 dígitos del autenticador" });
      return;
    }
    try {
      res.json({ backupCodes: await regenerateBackupCodes(req.user!.id, parsed.data.code) });
    } catch (err) {
      if (err instanceof InvalidCodeError) {
        res.status(401).json({ error: "El código del autenticador no es correcto" });
        return;
      }
      throw err;
    }
  })
);
