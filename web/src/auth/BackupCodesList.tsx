import { useState } from "react";

/** Muestra los códigos de respaldo (única vez) con opciones para copiarlos o descargarlos. */
export function BackupCodesList({ codes, email }: { codes: string[]; email?: string }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join("\n");

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // el navegador no permitió el portapapeles (p. ej. sin HTTPS): quedan visibles para copiarlos a mano
    }
  }

  function handleDownload() {
    const header = `Códigos de respaldo de InfoData${email ? ` — ${email}` : ""}\nCada código sirve una sola vez.\n\n`;
    const blob = new Blob([header + text + "\n"], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "infodata-codigos-respaldo.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="backup-codes">
      <ul className="backup-codes-grid">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="backup-codes-actions">
        <button type="button" className="btn btn-ghost" onClick={handleCopy}>
          {copied ? "Copiados" : "Copiar"}
        </button>
        <button type="button" className="btn btn-ghost" onClick={handleDownload}>
          Descargar .txt
        </button>
      </div>
    </div>
  );
}
