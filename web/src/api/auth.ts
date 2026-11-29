import { api } from "./client";
import { CurrentUser, Role } from "./types";

export interface Enrollment {
  otpauthUrl: string;
  qrDataUrl: string;
  secret: string;
}

export type LoginStart =
  | { status: "totp_required"; mfaToken: string }
  | { status: "enrollment_required"; mfaToken: string; enrollment: Enrollment };

export interface SessionResponse {
  token: string;
  role: Role;
  email: string;
}

/** Paso 1: contraseña. Nunca devuelve sesión — siempre falta el código del autenticador. */
export function login(email: string, password: string) {
  return api.post<LoginStart>("/auth/login", { email, password });
}

/** Paso 2: código del autenticador (o de respaldo). */
export function verifyLogin(mfaToken: string, code: string) {
  return api.post<SessionResponse>("/auth/login/verify", { mfaToken, code });
}

/** Paso 2 del primer login: confirma el QR escaneado. Los códigos de respaldo vienen una sola vez. */
export function enrollLogin(mfaToken: string, code: string) {
  return api.post<SessionResponse & { backupCodes: string[] }>("/auth/login/enroll", { mfaToken, code });
}

export function recoverPassword(email: string, code: string, newPassword: string) {
  return api.post<void>("/auth/recover", { email, code, newPassword });
}

export function logout() {
  return api.post<void>("/auth/logout");
}

export function me() {
  return api.get<CurrentUser>("/auth/me");
}

export function changePassword(currentPassword: string, newPassword: string, code: string) {
  return api.patch<void>("/auth/password", { currentPassword, newPassword, code });
}

export function getBackupCodesStatus() {
  return api.get<{ remaining: number }>("/auth/backup-codes");
}

export function regenerateBackupCodes(code: string) {
  return api.post<{ backupCodes: string[] }>("/auth/backup-codes", { code });
}
