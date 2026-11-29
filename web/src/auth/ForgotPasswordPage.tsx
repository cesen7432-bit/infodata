import { FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { recoverPassword } from "../api/auth";
import { BrandLogo } from "../dashboard/components/BrandLogo";

export function ForgotPasswordPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [useBackup, setUseBackup] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (newPassword.length < 8) {
      setError("La contraseña debe tener al menos 8 caracteres.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Las contraseñas no coinciden.");
      return;
    }

    setSubmitting(true);
    try {
      await recoverPassword(email.trim(), code.trim(), newPassword);
      navigate("/login", {
        replace: true,
        state: { message: "Contraseña restablecida. Inicia sesión con tu nueva contraseña." },
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo restablecer la contraseña.");
      setCode("");
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <BrandLogo size="lg" />
        <h1>Recuperar contraseña</h1>
        <p className="auth-sub">
          Confirma tu identidad con el código de tu app de autenticación (Google o Microsoft Authenticator) y elige
          una contraseña nueva.
        </p>

        <form onSubmit={handleSubmit} noValidate>
          <label className="field">
            <span>Correo</span>
            <input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
            />
          </label>

          <label className="field">
            <span>{useBackup ? "Código de respaldo" : "Código del autenticador"}</span>
            {useBackup ? (
              <input
                key="backup"
                className="code-input"
                autoComplete="off"
                placeholder="XXXXX-XXXXX"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
              />
            ) : (
              <input
                key="totp"
                className="code-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              />
            )}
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

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={submitting || !email.trim() || (useBackup ? code.trim().length < 10 : code.length !== 6)}
          >
            {submitting ? "Guardando…" : "Restablecer contraseña"}
          </button>
        </form>

        <p className="auth-footer">
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              setUseBackup((v) => !v);
              setCode("");
            }}
          >
            {useBackup ? "Usar el código del autenticador" : "¿No tienes el teléfono? Usa un código de respaldo"}
          </button>
          <br />
          <span className="auth-footer-note">
            ¿Sin teléfono ni códigos de respaldo? Pide a un administrador que restablezca tu acceso.
          </span>
          <br />
          <Link to="/login">Volver a iniciar sesión</Link>
        </p>
      </div>
    </div>
  );
}
