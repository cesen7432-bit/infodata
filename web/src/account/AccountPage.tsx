import { FormEvent, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AppHeader } from "../dashboard/components/AppHeader";
import { ApiError } from "../api/client";
import { changePassword, getBackupCodesStatus, regenerateBackupCodes } from "../api/auth";
import { useAuth } from "../auth/AuthContext";
import { BackupCodesList } from "../auth/BackupCodesList";

export function AccountPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (newPassword !== confirmPassword) {
      setError("Las contraseñas nuevas no coinciden.");
      return;
    }

    setSubmitting(true);
    try {
      await changePassword(currentPassword, newPassword, code);
      await logout();
      navigate("/login", { state: { message: "Contraseña actualizada. Inicia sesión de nuevo." }, replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cambiar la contraseña.");
      setCode("");
      setSubmitting(false);
    }
  }

  return (
    <div className="app-shell">
      <AppHeader />

      <main className="app-main">
        <h1 className="page-title">Mi cuenta</h1>

        <div className="auth-card">
          <h2 className="account-section-title">Cambiar contraseña</h2>
          <p className="auth-sub">
            Cambiar la contraseña de <strong>{user?.email}</strong>. Al confirmar se cerrará tu sesión actual y
            deberás volver a iniciar sesión con la contraseña nueva.
          </p>

          <form onSubmit={handleSubmit} noValidate>
            <label className="field">
              <span>Contraseña actual</span>
              <input
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
                autoFocus
              />
            </label>

            <label className="field">
              <span>Nueva contraseña</span>
              <input
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
              />
            </label>

            <label className="field">
              <span>Confirmar nueva contraseña</span>
              <input
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
              />
            </label>

            <label className="field">
              <span>Código del autenticador</span>
              <input
                className="code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                required
              />
            </label>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <button type="submit" className="btn btn-primary btn-block" disabled={submitting || code.length !== 6}>
              {submitting ? "Guardando…" : "Cambiar contraseña"}
            </button>
          </form>
        </div>

        <BackupCodesCard email={user?.email} />
      </main>
    </div>
  );
}

function BackupCodesCard({ email }: { email?: string }) {
  const [remaining, setRemaining] = useState<number | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    getBackupCodesStatus()
      .then((r) => setRemaining(r.remaining))
      .catch(() => setRemaining(null));
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await regenerateBackupCodes(code);
      setCodes(res.backupCodes);
      setRemaining(res.backupCodes.length);
      setCode("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron generar los códigos.");
      setCode("");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-card account-card">
      <h2 className="account-section-title">Códigos de respaldo</h2>
      <p className="auth-sub">
        Sirven para entrar o recuperar tu contraseña si no tienes el teléfono a mano.
        {remaining !== null && (
          <>
            {" "}
            Te quedan <strong>{remaining}</strong> sin usar.
          </>
        )}{" "}
        Generar códigos nuevos invalida los anteriores.
      </p>

      {codes ? (
        <>
          <p className="form-success">Guarda estos códigos ahora: no se volverán a mostrar.</p>
          <BackupCodesList codes={codes} email={email} />
          <button type="button" className="btn btn-ghost btn-block" onClick={() => setCodes(null)}>
            Listo
          </button>
        </>
      ) : (
        <form onSubmit={handleSubmit} noValidate>
          <label className="field">
            <span>Código del autenticador</span>
            <input
              className="code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
          </label>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <button type="submit" className="btn btn-primary btn-block" disabled={submitting || code.length !== 6}>
            {submitting ? "Generando…" : "Generar códigos nuevos"}
          </button>
        </form>
      )}
    </div>
  );
}
