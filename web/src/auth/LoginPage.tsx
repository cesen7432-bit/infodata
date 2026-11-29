import { FormEvent, useState } from "react";
import { Link, Location, Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./AuthContext";
import { ApiError } from "../api/client";
import * as authApi from "../api/auth";
import { BrandLogo } from "../dashboard/components/BrandLogo";
import { BackupCodesList } from "./BackupCodesList";

type Step =
  | { kind: "credentials" }
  | { kind: "code"; mfaToken: string }
  | { kind: "enroll"; mfaToken: string; enrollment: authApi.Enrollment }
  | { kind: "backup-codes"; token: string; codes: string[] };

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

/** El desafío del paso 2 venció o agotó intentos: el backend responde 401 con ese código. */
function isChallengeExpired(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401 && /expir|intentos/i.test(err.message);
}

export function LoginPage() {
  const { user, completeLogin } = useAuth();
  const location = useLocation();
  const [step, setStep] = useState<Step>({ kind: "credentials" });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [useBackup, setUseBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const locationState = location.state as { from?: Location; message?: string } | null;

  if (user) {
    return <Navigate to={locationState?.from?.pathname ?? "/"} replace />;
  }

  function restart(message?: string) {
    setStep({ kind: "credentials" });
    setPassword("");
    setCode("");
    setUseBackup(false);
    setError(message ?? null);
  }

  async function handleCredentials(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await authApi.login(email.trim(), password);
      setCode("");
      setStep(res.status === "totp_required" ? { kind: "code", mfaToken: res.mfaToken } : { kind: "enroll", ...res });
    } catch (err) {
      setError(errorText(err, "No se pudo iniciar sesión. Intenta de nuevo."));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCode(e: FormEvent) {
    e.preventDefault();
    if (step.kind !== "code") return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await authApi.verifyLogin(step.mfaToken, code);
      await completeLogin(res.token);
    } catch (err) {
      if (isChallengeExpired(err)) restart(errorText(err, ""));
      else setError(errorText(err, "No se pudo verificar el código."));
      setCode("");
      setSubmitting(false);
    }
  }

  async function handleEnroll(e: FormEvent) {
    e.preventDefault();
    if (step.kind !== "enroll") return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await authApi.enrollLogin(step.mfaToken, code);
      // No se inicia la sesión todavía: primero hay que mostrar los códigos de respaldo.
      setStep({ kind: "backup-codes", token: res.token, codes: res.backupCodes });
    } catch (err) {
      if (isChallengeExpired(err)) restart(errorText(err, ""));
      else setError(errorText(err, "No se pudo verificar el código."));
      setCode("");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleFinish() {
    if (step.kind !== "backup-codes") return;
    setSubmitting(true);
    try {
      await completeLogin(step.token);
    } catch (err) {
      setError(errorText(err, "No se pudo iniciar sesión."));
      setSubmitting(false);
    }
  }

  const errorBox = error && (
    <p className="form-error" role="alert">
      {error}
    </p>
  );

  return (
    <div className="auth-page">
      <div className={`auth-card${step.kind === "enroll" || step.kind === "backup-codes" ? " auth-card-wide" : ""}`}>
        <BrandLogo size="lg" />

        {step.kind === "credentials" && (
          <>
            <h1>Iniciar sesión</h1>
            <p className="auth-sub">Consulta y registro consolidado de identidad, en un solo lugar.</p>

            {locationState?.message && <p className="form-success">{locationState.message}</p>}

            <form onSubmit={handleCredentials} noValidate>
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
                <span>Contraseña</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </label>

              {errorBox}

              <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
                {submitting ? "Verificando…" : "Continuar"}
              </button>
            </form>

            <p className="auth-footer">
              <Link to="/recuperar-contrasena">¿Olvidaste tu contraseña?</Link>
            </p>
          </>
        )}

        {step.kind === "code" && (
          <>
            <h1>Verificación</h1>
            <p className="auth-sub">
              {useBackup
                ? "Ingresa uno de tus códigos de respaldo. Cada código sirve una sola vez."
                : "Abre Google Authenticator o Microsoft Authenticator e ingresa el código de 6 dígitos de InfoData."}
            </p>

            <form onSubmit={handleCode} noValidate>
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
                    autoFocus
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
                    autoFocus
                  />
                )}
              </label>

              {errorBox}

              <button
                type="submit"
                className="btn btn-primary btn-block"
                disabled={submitting || (useBackup ? code.trim().length < 10 : code.length !== 6)}
              >
                {submitting ? "Verificando…" : "Ingresar"}
              </button>
            </form>

            <p className="auth-footer">
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  setUseBackup((v) => !v);
                  setCode("");
                  setError(null);
                }}
              >
                {useBackup ? "Usar el código del autenticador" : "¿No tienes el teléfono? Usa un código de respaldo"}
              </button>
              <br />
              <button type="button" className="btn-link" onClick={() => restart()}>
                Volver
              </button>
            </p>
          </>
        )}

        {step.kind === "enroll" && (
          <>
            <h1>Configura tu autenticador</h1>
            <p className="auth-sub">
              Por seguridad, InfoData exige un código de verificación en cada inicio de sesión. Es gratis y se
              configura una sola vez.
            </p>

            <ol className="enroll-steps">
              <li>
                Instala <strong>Google Authenticator</strong> o <strong>Microsoft Authenticator</strong> en tu
                teléfono.
              </li>
              <li>En la app, agrega una cuenta y escanea este código QR:</li>
            </ol>

            <div className="enroll-qr">
              <img src={step.enrollment.qrDataUrl} alt="Código QR para vincular el autenticador" width={200} height={200} />
            </div>

            <details className="enroll-manual">
              <summary>¿No puedes escanear? Ingresa la clave manualmente</summary>
              <code>{step.enrollment.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
              <p>Tipo: basada en tiempo · Cuenta: {email.trim()}</p>
            </details>

            <form onSubmit={handleEnroll} noValidate>
              <label className="field">
                <span>3. Ingresa el código de 6 dígitos que muestra la app</span>
                <input
                  className="code-input"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  autoFocus
                />
              </label>

              {errorBox}

              <button type="submit" className="btn btn-primary btn-block" disabled={submitting || code.length !== 6}>
                {submitting ? "Verificando…" : "Activar y continuar"}
              </button>
            </form>

            <p className="auth-footer">
              <button type="button" className="btn-link" onClick={() => restart()}>
                Volver
              </button>
            </p>
          </>
        )}

        {step.kind === "backup-codes" && (
          <>
            <h1>Guarda tus códigos de respaldo</h1>
            <p className="auth-sub">
              Si pierdes o cambias de teléfono, podrás entrar o recuperar tu contraseña con uno de estos códigos.
              Cada uno sirve una sola vez. <strong>No se volverán a mostrar.</strong>
            </p>

            <BackupCodesList codes={step.codes} email={email.trim()} />

            {errorBox}

            <button type="button" className="btn btn-primary btn-block" disabled={submitting} onClick={handleFinish}>
              {submitting ? "Ingresando…" : "Ya los guardé, continuar"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
