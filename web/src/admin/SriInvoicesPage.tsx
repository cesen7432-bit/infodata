import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Download, ExternalLink, FileArchive, Puzzle, Send, ShieldCheck, Trash2 } from "lucide-react";
import { AppHeader } from "../dashboard/components/AppHeader";
import { ApiError } from "../api/client";
import {
  createSriInvoiceJob,
  deleteFailedSriInvoiceJobs,
  deleteSriInvoiceJob,
  downloadSriInvoiceZip,
  DocumentTypeOption,
  getSriInvoiceJob,
  listDocumentTypes,
  listSriInvoiceJobs,
  SriInvoiceJobStatus,
  SriInvoiceJobSummary,
} from "../api/sriInvoices";

const MONTHS = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

const CURRENT_YEAR = new Date().getFullYear();
const YEARS = Array.from({ length: 5 }, (_, i) => CURRENT_YEAR - i);

const STATUS_LABEL: Record<SriInvoiceJobStatus, string> = {
  PENDING: "Pendiente",
  RUNNING: "En curso",
  COMPLETED: "Completado",
  FAILED: "Falló",
};

const STATUS_CLASS: Record<SriInvoiceJobStatus, string> = {
  PENDING: "status-unchecked",
  RUNNING: "status-blocked",
  COMPLETED: "status-found",
  FAILED: "status-error",
};

function periodLabel(year: number, month: number): string {
  return `${MONTHS[month - 1]} ${year}`;
}

/** La extensión se descarga con la dirección de este InfoData ya configurada. */
function extensionZipUrl(): string {
  const infodataUrl = `${window.location.origin}${import.meta.env.BASE_URL}`.replace(/\/+$/, "");
  return `${import.meta.env.BASE_URL}api/extension/sri-comprobantes.zip?base=${encodeURIComponent(infodataUrl)}`;
}

const SRI_URL = "https://srienlinea.sri.gob.ec/sri-en-linea/inicio/NAT";

/**
 * La vía que funciona hoy: el usuario consulta en SRI en línea con su propio
 * navegador (pasa el reCAPTCHA como cualquier persona) y la extensión baja
 * todos los XML/RIDE de la tabla y los sube a esta cuenta: aparecen en
 * "Mis descargas" con su .zip.
 */
function ExtensionCard() {
  return (
    <section className="ext-hero">
      <div className="ext-hero-top">
        <div className="ext-hero-icon">
          <Puzzle size={22} />
        </div>
        <div className="ext-hero-text">
          <h2>Extensión InfoData para Chrome, Edge y Firefox</h2>
          <p>Consultas en SRI en línea como siempre y los comprobantes llegan solos a tu cuenta.</p>
        </div>
        <div className="ext-hero-actions">
          <a className="btn btn-primary" href={extensionZipUrl()} download>
            <Download size={16} /> Descargar extensión
          </a>
          <a className="btn btn-ghost" href={SRI_URL} target="_blank" rel="noreferrer">
            Abrir SRI en línea <ExternalLink size={14} />
          </a>
        </div>
      </div>

      <ol className="ext-flow">
        <li>
          <span className="ext-flow-num">1</span>
          <div>
            <strong>Instala la extensión</strong>
            <span>Una sola vez por computadora.</span>
          </div>
        </li>
        <li>
          <span className="ext-flow-num">2</span>
          <div>
            <strong>Inicia sesión en InfoData</strong>
            <span>Desde el ícono de la extensión, con tu código del autenticador.</span>
          </div>
        </li>
        <li>
          <span className="ext-flow-num">3</span>
          <div>
            <strong>Pulsa «Consultar» en el SRI</strong>
            <span>Se descargan los XML y RIDE de todas las páginas y aparecen abajo.</span>
          </div>
        </li>
      </ol>

      <details className="ext-details">
        <summary>Cómo instalarla y dónde consultar</summary>
        <div className="ext-details-grid">
          <div>
            <h3>Instalación en Chrome / Edge</h3>
            <ol>
              <li>Descarga la extensión y descomprime el .zip en una carpeta que no vayas a borrar.</li>
              <li>
                Abre <code>chrome://extensions</code> o <code>edge://extensions</code>.
              </li>
              <li>
                Activa el <strong>Modo de desarrollador</strong>.
              </li>
              <li>
                Pulsa <strong>Cargar descomprimida</strong> y elige la carpeta <code>infodata-sri-comprobantes</code>.
              </li>
              <li>Fija la extensión en la barra (ícono de rompecabezas) para tenerla a mano.</li>
            </ol>
            <h3 className="ext-subtitle">En Firefox</h3>
            <ol>
              <li>
                Abre <code>about:debugging#/runtime/this-firefox</code>.
              </li>
              <li>
                Pulsa <strong>Cargar complemento temporal…</strong> y elige el archivo <code>manifest.json</code> de la
                carpeta.
              </li>
              <li>
                Si Firefox lo pide, permite el acceso a <code>srienlinea.sri.gob.ec</code>.
              </li>
            </ol>
            <p className="extension-note">
              Firefox quita los complementos temporales al cerrarse: hay que volver a cargarla cada vez que lo abres.
            </p>
          </div>
          <div>
            <h3>En SRI en línea</h3>
            <p className="ext-path">
              Facturación electrónica <ChevronRight size={13} /> Producción <ChevronRight size={13} /> Consultas{" "}
              <ChevronRight size={13} /> Comprobantes electrónicos recibidos
            </p>
            <ul>
              <li>
                Elige año, mes, día <strong>Todos</strong> y el tipo de comprobante, y pulsa <strong>Consultar</strong>.
              </li>
              <li>El avance se ve en el panel de InfoData, abajo a la izquierda de la página del SRI.</li>
              <li>Cada consulta queda como una descarga separada en tu cuenta.</li>
            </ul>
            <p className="ext-privacy">
              <ShieldCheck size={14} /> Tu contraseña del SRI no sale de tu navegador: a InfoData solo llegan los archivos.
            </p>
          </div>
        </div>
      </details>
    </section>
  );
}

export function SriInvoicesPage() {
  const [jobs, setJobs] = useState<SriInvoiceJobSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  const reloadJobs = useCallback(() => {
    listSriInvoiceJobs()
      .then(setJobs)
      .catch((err) => setError(err instanceof ApiError ? err.message : "No se pudo cargar el historial."));
  }, []);

  useEffect(reloadJobs, [reloadJobs]);

  // Las descargas que sube la extensión aparecen sin recargar la página.
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") reloadJobs();
    }, 10000);
    return () => clearInterval(id);
  }, [reloadJobs]);

  // Abre sola la descarga más reciente para que se vea su avance (y otra si se borró la abierta).
  useEffect(() => {
    if (!jobs) return;
    if (!selectedJobId || !jobs.some((j) => j.id === selectedJobId)) setSelectedJobId(jobs[0]?.id ?? null);
  }, [jobs, selectedJobId]);

  const failedCount = jobs?.filter((j) => j.status === "FAILED").length ?? 0;

  async function handleDelete(job: SriInvoiceJobSummary) {
    if (!confirm(`¿Eliminar la descarga de ${periodLabel(job.periodFromYear, job.periodFromMonth)} (${job.ruc})? También se borra su .zip.`)) return;
    try {
      await deleteSriInvoiceJob(job.id);
      setJobs((prev) => prev?.filter((j) => j.id !== job.id) ?? prev);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo eliminar la descarga.");
    }
  }

  async function handleDeleteFailed() {
    if (!confirm(`¿Eliminar las ${failedCount} descargas fallidas del historial?`)) return;
    try {
      await deleteFailedSriInvoiceJobs();
      setJobs((prev) => prev?.filter((j) => j.status !== "FAILED") ?? prev);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron eliminar las descargas fallidas.");
    }
  }

  return (
    <div className="app-shell">
      <AppHeader />

      <main className="app-main">
        <h1 className="page-title">Comprobantes del SRI</h1>
        <p className="page-lead">
          Descarga los comprobantes electrónicos recibidos (XML + RIDE) y guárdalos en tu cuenta, organizados en un
          .zip por fecha de emisión.
        </p>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <ExtensionCard />

        <section className="sri-downloads">
          <div className="sri-downloads-head">
            <h2>Mis descargas</h2>
            <span className="fact-time">Se actualiza automáticamente</span>
            {failedCount > 0 && (
              <button type="button" className="btn btn-ghost btn-small sri-clear-failed" onClick={handleDeleteFailed}>
                <Trash2 size={14} /> Eliminar fallidas ({failedCount})
              </button>
            )}
          </div>

          {jobs?.length === 0 ? (
            <div className="sri-empty">
              <FileArchive size={28} />
              <p>
                Todavía no hay descargas. Instala la extensión y pulsa <strong>Consultar</strong> en SRI en línea: la
                descarga aparecerá aquí.
              </p>
            </div>
          ) : (
            <div className="bulk-layout">
              <div className="bulk-jobs-list sri-job-list-wrap">
                <ul className="sri-job-list">
                  {jobs?.map((job) => (
                    <li key={job.id} className={`sri-job-row${selectedJobId === job.id ? " is-active" : ""}`}>
                      <button type="button" className="sri-job-item" onClick={() => setSelectedJobId(job.id)}>
                        <span className="sri-job-line">
                          <strong>
                            {periodLabel(job.periodFromYear, job.periodFromMonth)}
                            {(job.periodFromYear !== job.periodToYear || job.periodFromMonth !== job.periodToMonth) &&
                              ` — ${periodLabel(job.periodToYear, job.periodToMonth)}`}
                          </strong>
                          <span className={`pill ${STATUS_CLASS[job.status]}`}>{STATUS_LABEL[job.status]}</span>
                          {job.origin === "EXTENSION" && <span className="pill pill-origin">Extensión</span>}
                        </span>
                        <span className="sri-job-meta">
                          <span className="sri-job-ruc">{job.ruc}</span>
                          {" · "}
                          {new Date(job.createdAt).toLocaleString("es-EC", { dateStyle: "short", timeStyle: "short" })}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="sri-job-delete"
                        title={job.status === "RUNNING" ? "No se puede eliminar mientras está en curso" : "Eliminar descarga"}
                        aria-label="Eliminar descarga"
                        disabled={job.status === "RUNNING"}
                        onClick={() => handleDelete(job)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="bulk-job-detail-wrap">
                {selectedJobId ? (
                  <JobDetailPanel jobId={selectedJobId} onSettled={reloadJobs} />
                ) : (
                  <p className="section-empty">Elige una descarga de la lista para ver su detalle.</p>
                )}
              </div>
            </div>
          )}
        </section>

        <details className="sri-legacy">
          <summary>
            <span>Descarga automática desde el servidor</span>
            <span className="pill status-error">No disponible por ahora</span>
          </summary>
          <p className="extension-note">
            El SRI rechaza esta vía con su verificación reCAPTCHA (&quot;Captcha incorrecta&quot;). Requiere la
            contraseña de SRI en línea del RUC; no se guarda, se usa una sola vez. Usa la extensión hasta que eso cambie.
          </p>
          <NewJobForm
            onCreated={(jobId) => {
              setSelectedJobId(jobId);
              reloadJobs();
            }}
          />
        </details>
      </main>
    </div>
  );
}

function NewJobForm({ onCreated }: { onCreated: (jobId: string) => void }) {
  const [docTypes, setDocTypes] = useState<DocumentTypeOption[] | null>(null);
  const [ruc, setRuc] = useState("");
  const [password, setPassword] = useState("");
  const [documentType, setDocumentType] = useState<number | null>(null);
  const [fromYear, setFromYear] = useState(CURRENT_YEAR);
  const [fromMonth, setFromMonth] = useState(new Date().getMonth() + 1);
  const [toYear, setToYear] = useState(CURRENT_YEAR);
  const [toMonth, setToMonth] = useState(new Date().getMonth() + 1);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    listDocumentTypes()
      .then((types) => {
        setDocTypes(types);
        if (types.length > 0) setDocumentType(types[0].value);
      })
      .catch(() => setError("No se pudo cargar los tipos de comprobante."));
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!ruc.trim() || !password) {
      setError("Ingresa el RUC y la contraseña de SRI en línea.");
      return;
    }
    if (documentType === null) {
      setError("Elige un tipo de comprobante.");
      return;
    }
    if (fromYear > toYear || (fromYear === toYear && fromMonth > toMonth)) {
      setError("El período 'desde' no puede ser posterior a 'hasta'.");
      return;
    }

    setSubmitting(true);
    try {
      const { jobId } = await createSriInvoiceJob({
        ruc: ruc.trim(),
        password,
        documentType,
        from: { year: fromYear, month: fromMonth },
        to: { year: toYear, month: toMonth },
      });
      setPassword("");
      onCreated(jobId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo iniciar la descarga.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="bulk-form" onSubmit={handleSubmit}>
      <div className="inline-form-actions" style={{ flexWrap: "wrap", gap: 14 }}>
        <label className="field">
          <span>RUC</span>
          <input type="text" value={ruc} onChange={(e) => setRuc(e.target.value)} placeholder="1790012345001" />
        </label>
        <label className="field">
          <span>Contraseña de SRI en línea</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
        </label>
        <label className="field">
          <span>Tipo de comprobante</span>
          <select value={documentType ?? ""} onChange={(e) => setDocumentType(Number(e.target.value))}>
            {docTypes?.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="inline-form-actions" style={{ flexWrap: "wrap", gap: 14 }}>
        <label className="field">
          <span>Desde</span>
          <div style={{ display: "flex", gap: 8 }}>
            <select value={fromMonth} onChange={(e) => setFromMonth(Number(e.target.value))}>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </select>
            <select value={fromYear} onChange={(e) => setFromYear(Number(e.target.value))}>
              {YEARS.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>
        </label>
        <label className="field">
          <span>Hasta</span>
          <div style={{ display: "flex", gap: 8 }}>
            <select value={toMonth} onChange={(e) => setToMonth(Number(e.target.value))}>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </select>
            <select value={toYear} onChange={(e) => setToYear(Number(e.target.value))}>
              {YEARS.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>
        </label>
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <div className="inline-form-actions">
        <button type="submit" className="btn btn-primary" disabled={submitting}>
          <Send size={15} strokeWidth={2} aria-hidden="true" />
          {submitting ? "Iniciando…" : "Generar descarga"}
        </button>
      </div>
    </form>
  );
}

function JobDetailPanel({ jobId, onSettled }: { jobId: string; onSettled: () => void }) {
  const [job, setJob] = useState<SriInvoiceJobSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const settledNotified = useRef(false);

  useEffect(() => {
    setJob(null);
    settledNotified.current = false;
  }, [jobId]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      try {
        const data = await getSriInvoiceJob(jobId);
        if (cancelled) return;
        setJob(data);
        if (data.status === "RUNNING" || data.status === "PENDING") {
          timer = setTimeout(poll, 3000);
        } else if (!settledNotified.current) {
          settledNotified.current = true;
          onSettled();
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "No se pudo cargar la descarga.");
      }
    }

    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  async function handleDownload() {
    if (!job) return;
    setDownloading(true);
    try {
      await downloadSriInvoiceZip(job);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo descargar el archivo.");
    } finally {
      setDownloading(false);
    }
  }

  if (error) {
    return (
      <p className="form-error" role="alert">
        {error}
      </p>
    );
  }

  if (!job) {
    return (
      <div className="expediente-loading">
        <div className="spinner" aria-hidden="true" />
        <p>Cargando…</p>
      </div>
    );
  }

  return (
    <div>
      <div className="bulk-detail-head">
        <span className={`pill ${STATUS_CLASS[job.status]}`}>{STATUS_LABEL[job.status]}</span>
        {(job.status === "RUNNING" || job.status === "PENDING") && <span className="fact-time">Actualizando automáticamente…</span>}
        {job.status === "COMPLETED" && (
          <button type="button" className="btn btn-primary btn-tiny" onClick={handleDownload} disabled={downloading}>
            <FileArchive size={14} strokeWidth={2} aria-hidden="true" /> {downloading ? "Descargando…" : "Descargar .zip"}
          </button>
        )}
      </div>

      <div className="bulk-counts">
        <div className="bulk-count-stat">
          <span className="bulk-count-value">{job.ruc}</span>
          <span className="bulk-count-label">RUC</span>
        </div>
        <div className="bulk-count-stat">
          <span className="bulk-count-value" style={{ color: "var(--good)" }}>
            {job.totalDownloaded ?? 0}
          </span>
          <span className="bulk-count-label">Descargados</span>
        </div>
        <div className="bulk-count-stat">
          <span className="bulk-count-value" style={{ color: "var(--ink-soft)" }}>
            {job.totalFound ?? 0}
          </span>
          <span className="bulk-count-label">Encontrados</span>
        </div>
      </div>

      <p className="fact-meta">
        Período: {periodLabel(job.periodFromYear, job.periodFromMonth)}
        {(job.periodFromYear !== job.periodToYear || job.periodFromMonth !== job.periodToMonth) &&
          ` — ${periodLabel(job.periodToYear, job.periodToMonth)}`}
        {" · "}
        {job.origin === "EXTENSION" ? "Subido desde la extensión" : "Descargado por el servidor"}
      </p>

      {job.status === "FAILED" && job.errorMessage && (
        <p className="form-error" role="alert">
          {job.errorMessage}
        </p>
      )}
      {job.status === "COMPLETED" && job.errorMessage && <p className="extension-note">{job.errorMessage}</p>}
    </div>
  );
}
