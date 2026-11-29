import { Prisma, User } from "@prisma/client";
import { prisma } from "../db/prisma";
import { comparePassword, hashPassword } from "./password";
import {
  createSession,
  generateSessionToken,
  hashToken,
  revokeAllSessionsForUser,
  revokeSession,
  SessionClient,
  sessionExpiry,
} from "./session";
import {
  buildEnrollment,
  decryptSecret,
  encryptSecret,
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  isTotpFormat,
  verifyTotp,
} from "./totp";

export class InvalidCredentialsError extends Error {}
/** El paso intermedio del login expiró, ya se usó o agotó sus intentos: hay que volver a poner la contraseña. */
export class InvalidMfaChallengeError extends Error {}
export class InvalidCodeError extends Error {}

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHALLENGE_MAX_ATTEMPTS = 5;

type Tx = Prisma.TransactionClient;

export type LoginStartResult =
  | { status: "totp_required"; mfaToken: string }
  | {
      status: "enrollment_required";
      mfaToken: string;
      enrollment: { otpauthUrl: string; qrDataUrl: string; secret: string };
    };

export interface SessionResult {
  token: string;
  role: string;
  email: string;
}

// ── Paso 1: contraseña ──────────────────────────────────────────────

/**
 * Verifica correo + contraseña. Nunca devuelve una sesión directamente: el
 * autenticador es obligatorio, así que siempre queda un segundo paso —
 * ingresar el código, o vincular la app si el usuario todavía no lo hizo.
 */
export async function startLogin(email: string, password: string, client: SessionClient = "web"): Promise<LoginStartResult> {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.isActive) throw new InvalidCredentialsError();

  const valid = await comparePassword(password, user.passwordHash);
  if (!valid) throw new InvalidCredentialsError();

  const mfaToken = generateSessionToken();
  await prisma.mfaChallenge.create({
    data: { userId: user.id, tokenHash: hashToken(mfaToken), expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS), client },
  });

  if (user.totpEnabledAt && user.totpSecret) {
    return { status: "totp_required", mfaToken };
  }

  // Se reutiliza el secreto pendiente si ya había uno: así un QR escaneado
  // en un intento anterior (que no se llegó a confirmar) sigue sirviendo.
  let secret: string;
  if (user.totpSecret) {
    secret = decryptSecret(user.totpSecret);
  } else {
    secret = generateTotpSecret();
    await prisma.user.update({ where: { id: user.id }, data: { totpSecret: encryptSecret(secret) } });
  }

  return { status: "enrollment_required", mfaToken, enrollment: await buildEnrollment(user.email, secret) };
}

/**
 * Consume un intento del desafío (atómico) y devuelve su usuario. Los
 * intentos se cuentan antes de verificar el código, así que como mucho se
 * prueban CHALLENGE_MAX_ATTEMPTS códigos por cada contraseña correcta.
 */
async function useChallengeAttempt(mfaToken: string): Promise<{ challengeId: string; client: SessionClient; user: User }> {
  const tokenHash = hashToken(mfaToken);
  const { count } = await prisma.mfaChallenge.updateMany({
    where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: CHALLENGE_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (count === 0) throw new InvalidMfaChallengeError();

  const challenge = await prisma.mfaChallenge.findUnique({ where: { tokenHash }, include: { user: true } });
  if (!challenge || !challenge.user.isActive) throw new InvalidMfaChallengeError();
  return { challengeId: challenge.id, client: challenge.client === "extension" ? "extension" : "web", user: challenge.user };
}

async function closeChallengeAndCreateSession(challengeId: string, client: SessionClient, user: User): Promise<SessionResult> {
  const { count } = await prisma.mfaChallenge.updateMany({
    where: { id: challengeId, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (count === 0) throw new InvalidMfaChallengeError();

  // Una sola sesión activa por usuario y cliente: un login nuevo en la web
  // cierra la sesión web anterior, pero no la de la extensión (y viceversa).
  await revokeAllSessionsForUser(user.id, client);
  const token = generateSessionToken();
  await createSession(user.id, token, sessionExpiry(), client);
  return { token, role: user.role, email: user.email };
}

// ── Segundo factor ──────────────────────────────────────────────────

/**
 * Acepta un código de 6 dígitos del autenticador o un código de respaldo.
 * El TOTP no se puede reutilizar (totpLastStep) y el de respaldo se quema.
 */
async function verifySecondFactor(user: User, code: string, tx: Tx = prisma): Promise<boolean> {
  if (!user.totpEnabledAt || !user.totpSecret) return false;

  if (isTotpFormat(code)) {
    const step = verifyTotp(code, decryptSecret(user.totpSecret));
    if (step === null) return false;
    const { count } = await tx.user.updateMany({
      where: { id: user.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
      data: { totpLastStep: step },
    });
    return count > 0;
  }

  const { count } = await tx.mfaBackupCode.updateMany({
    where: { userId: user.id, codeHash: hashBackupCode(code), usedAt: null },
    data: { usedAt: new Date() },
  });
  return count > 0;
}

async function replaceBackupCodes(userId: string, tx: Tx = prisma): Promise<string[]> {
  const codes = generateBackupCodes();
  await tx.mfaBackupCode.deleteMany({ where: { userId } });
  await tx.mfaBackupCode.createMany({ data: codes.map((c) => ({ userId, codeHash: hashBackupCode(c) })) });
  return codes;
}

// ── Paso 2: código ──────────────────────────────────────────────────

export async function completeLoginWithCode(mfaToken: string, code: string): Promise<SessionResult> {
  const { challengeId, client, user } = await useChallengeAttempt(mfaToken);
  if (!user.totpEnabledAt) throw new InvalidMfaChallengeError();

  const ok = await verifySecondFactor(user, code);
  if (!ok) throw new InvalidCodeError();

  return closeChallengeAndCreateSession(challengeId, client, user);
}

/** Primer login: confirma que la app quedó vinculada (código válido) y la activa. */
export async function completeEnrollment(
  mfaToken: string,
  code: string
): Promise<SessionResult & { backupCodes: string[] }> {
  const { challengeId, client, user } = await useChallengeAttempt(mfaToken);
  if (user.totpEnabledAt || !user.totpSecret) throw new InvalidMfaChallengeError();

  const step = verifyTotp(code, decryptSecret(user.totpSecret));
  if (step === null) throw new InvalidCodeError();

  const backupCodes = await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { totpEnabledAt: new Date(), totpLastStep: step } });
    return replaceBackupCodes(user.id, tx);
  });

  const session = await closeChallengeAndCreateSession(challengeId, client, user);
  return { ...session, backupCodes };
}

// ── Recuperación y cambio de contraseña ─────────────────────────────

/**
 * "Olvidé mi contraseña": correo + código del autenticador (o de respaldo).
 * Mismo error para correo inexistente, sin autenticador o código inválido,
 * para no revelar qué cuentas existen.
 */
export async function recoverPassword(email: string, code: string, newPassword: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.isActive) throw new InvalidCredentialsError();

  const ok = await verifySecondFactor(user, code);
  if (!ok) throw new InvalidCredentialsError();

  const passwordHash = await hashPassword(newPassword);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
  await revokeAllSessionsForUser(user.id);
}

/**
 * Cambio de contraseña por el propio usuario: contraseña actual + código.
 * Revoca todas las sesiones, incluida la que hizo el cambio.
 */
export async function changeOwnPassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  code: string
): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new InvalidCredentialsError();

  const valid = await comparePassword(currentPassword, user.passwordHash);
  if (!valid) throw new InvalidCredentialsError();

  const ok = await verifySecondFactor(user, code);
  if (!ok) throw new InvalidCodeError();

  const passwordHash = await hashPassword(newPassword);
  await prisma.user.update({ where: { id: userId }, data: { passwordHash } });
  await revokeAllSessionsForUser(userId);
}

/** Genera un juego nuevo de códigos de respaldo (invalida los anteriores). Pide un código del autenticador. */
export async function regenerateBackupCodes(userId: string, code: string): Promise<string[]> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !isTotpFormat(code)) throw new InvalidCodeError();

  const ok = await verifySecondFactor(user, code);
  if (!ok) throw new InvalidCodeError();

  return replaceBackupCodes(userId);
}

export async function countRemainingBackupCodes(userId: string): Promise<number> {
  return prisma.mfaBackupCode.count({ where: { userId, usedAt: null } });
}

/**
 * Desvincula el autenticador (lo usa el admin cuando alguien pierde el
 * teléfono). En el próximo login el usuario tendrá que escanear un QR nuevo.
 */
export async function resetMfa(userId: string): Promise<void> {
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { totpSecret: null, totpEnabledAt: null, totpLastStep: null } }),
    prisma.mfaBackupCode.deleteMany({ where: { userId } }),
    prisma.mfaChallenge.deleteMany({ where: { userId } }),
  ]);
  await revokeAllSessionsForUser(userId);
}

export async function logout(token: string): Promise<void> {
  await revokeSession(token);
}
