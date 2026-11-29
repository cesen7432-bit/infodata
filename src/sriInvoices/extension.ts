import path from "path";
import fs from "fs";
import { Router } from "express";
import { ZipArchive } from "archiver";
import { logger } from "../lib/logger";

/**
 * Carpeta de la extensión de Chrome/Edge (extension/sri-comprobantes). Vive
 * al mismo nivel que src/ y dist/, así que esta ruta relativa sirve tanto en
 * dev (ts-node desde src/) como compilado (node desde dist/).
 */
const EXTENSION_DIR = path.join(__dirname, "../../extension/sri-comprobantes");

export const sriExtensionRouter = Router();

/**
 * Descarga de la extensión como .zip para instalarla en modo desarrollador
 * ("Cargar descomprimida"). Pública a propósito: es solo código de la
 * extensión, sin datos ni credenciales — y un <a href> no puede mandar el
 * token de sesión.
 */
/**
 * Dirección de InfoData que el popup propone por defecto. La manda la propia
 * web (`?base=` con su URL actual, incluido el prefijo del proxy) porque
 * detrás de Apache el backend no conoce el prefijo `/infodata`. Solo es un
 * valor sugerido: el usuario lo ve y puede cambiarlo en el popup.
 */
function defaultBaseUrl(raw: unknown): string {
  try {
    const u = new URL(String(raw ?? ""));
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return (u.origin + u.pathname).replace(/\/+$/, "");
  } catch {
    return "";
  }
}

sriExtensionRouter.get("/sri-comprobantes.zip", (req, res, next) => {
  if (!fs.existsSync(path.join(EXTENSION_DIR, "manifest.json"))) {
    res.status(404).json({ error: "La extensión no está incluida en este despliegue" });
    return;
  }

  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="infodata-sri-comprobantes.zip"');

  const archive = new ZipArchive({ zlib: { level: 9 } });
  archive.on("error", (err: Error) => {
    logger.error("No se pudo empaquetar la extensión", { error: err.message });
    next(err);
  });
  archive.pipe(res);
  // Dentro de una carpeta para que al descomprimir quede "infodata-sri-comprobantes/manifest.json".
  // config.js se reemplaza por uno con la dirección de este InfoData.
  archive.directory(EXTENSION_DIR, "infodata-sri-comprobantes", (entry) => (entry.name === "config.js" ? false : entry));
  archive.append(`self.INFODATA_DEFAULT_URL = ${JSON.stringify(defaultBaseUrl(req.query.base))};\n`, {
    name: "infodata-sri-comprobantes/config.js",
  });
  archive.finalize();
});
