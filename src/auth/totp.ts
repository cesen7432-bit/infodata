import crypto from "crypto";
import { authenticator } from "otplib";
import QRCode from "qrcode";
import { env } from "../config/env";

// RFC 6238 estándar (SHA1, 6 dígitos, 30 s) — lo que esperan Google y
// Microsoft Authenticator. window: 1 acepta el código anterior/siguiente
// para tolerar relojes de teléfono un poco desfasados.
authenticator.options = { step: 30, digits: 6, window: 1 };

const STEP_SECONDS = 30;

// ── Cifrado del secreto en BD (AES-256-GCM) ─────────────────────────

const KEY = crypto.createHash("sha256").update(env.MFA_ENCRYPTION_KEY).digest();

export function encryptSecret(secret: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const enc = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), enc.toString("base64")].join(":");
}

export function decryptSecret(payload: string): string {
  const [version, iv, tag, enc] = payload.split(":");
  if (version !== "v1" || !iv || !tag || !enc) throw new Error("Secreto TOTP con formato desconocido");
  const decipher = crypto.createDecipheriv("aes-256-gcm", KEY, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(enc, "base64")), decipher.final()]).toString("utf8");
}

// ── TOTP ────────────────────────────────────────────────────────────

export function generateTotpSecret(): string {
  return authenticator.generateSecret(20); // 160 bits, base32
}

export function normalizeCode(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase();
}

export function isTotpFormat(code: string): boolean {
  return /^\d{6}$/.test(normalizeCode(code));
}

/**
 * Verifica un código y devuelve el "step" (ventana de 30 s) al que
 * corresponde, o null si no es válido. Quien llama compara contra
 * totpLastStep para rechazar un código ya usado.
 */
export function verifyTotp(code: string, secret: string): number | null {
  const token = normalizeCode(code);
  if (!/^\d{6}$/.test(token)) return null;
  const delta = authenticator.checkDelta(token, secret);
  if (delta === null) return null;
  return Math.floor(Date.now() / 1000 / STEP_SECONDS) + delta;
}

export async function buildEnrollment(email: string, secret: string) {
  const otpauthUrl = authenticator.keyuri(email, env.MFA_ISSUER, secret);
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 220 });
  return { otpauthUrl, qrDataUrl, secret };
}

// ── Códigos de respaldo ─────────────────────────────────────────────

const BACKUP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin 0/O/1/I para no confundir

export function generateBackupCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    const bytes = crypto.randomBytes(10);
    const chars = Array.from(bytes, (b) => BACKUP_ALPHABET[b % BACKUP_ALPHABET.length]).join("");
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
}

/** Alta entropía (50 bits) y un solo uso: SHA-256 alcanza, no hace falta bcrypt. */
export function hashBackupCode(code: string): string {
  return crypto.createHash("sha256").update(normalizeCode(code)).digest("hex");
}
