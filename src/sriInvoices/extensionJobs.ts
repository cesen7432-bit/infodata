import path from "path";
import fs from "fs/promises";
import express, { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { env } from "../config/env";
import { logger } from "../lib/logger";
import { asyncHandler } from "../lib/asyncHandler";
import { zipDirectory } from "./archive";
import { isDocumentTypeCode } from "./types";

/**
 * Descargas hechas por la extensión de Chrome/Edge: el usuario consulta en
 * SRI en línea con su propio navegador (pasa el reCAPTCHA como cualquier
 * persona) y la extensión sube aquí cada XML/RIDE. Al terminar se arma el
 * .zip igual que en los jobs del worker, así aparece en "Descargas
 * anteriores" con el mismo botón de descarga.
 *
 * Se monta dentro de sriInvoicesRouter, que ya exige sesión + rol ADMIN.
 */
export const extensionJobsRouter = Router();

/** Si la extensión deja de mandar archivos este tiempo, el job se da por fallido. */
const STALE_AFTER_MS = 30 * 60 * 1000;

/** Solo rutas que arma la propia extensión: AAAA/MM/DD/<clave 49 dígitos>.(xml|pdf) o resumen.csv. */
const FILE_PATH_RE = /^(?:(?:\d{4}\/\d{2}\/\d{2}|sin-fecha)\/\d{49}\.(?:xml|pdf)|resumen\.csv)$/;

function workDirFor(jobId: string): string {
  return path.join(env.SRI_INVOICES_STORAGE_DIR, "_work", jobId);
}

async function findRunningJob(jobId: string, userId: string) {
  const job = await prisma.sriInvoiceJob.findUnique({ where: { id: jobId } });
  if (!job || job.requestedById !== userId || job.origin !== "EXTENSION") return null;
  return job;
}

/** Marca como fallidos los jobs de la extensión que quedaron abandonados (pestaña cerrada, etc.). */
export async function expireStaleExtensionJobs(userId: string): Promise<void> {
  const cutoff = new Date(Date.now() - STALE_AFTER_MS);
  const stale = await prisma.sriInvoiceJob.findMany({
    where: { requestedById: userId, origin: "EXTENSION", status: "RUNNING", lastActivityAt: { lt: cutoff } },
    select: { id: true },
  });
  for (const { id } of stale) {
    await prisma.sriInvoiceJob.update({
      where: { id },
      data: {
        status: "FAILED",
        errorMessage: "La extensión dejó de enviar archivos (¿se cerró la pestaña del SRI?).",
        completedAt: new Date(),
      },
    });
    await fs.rm(workDirFor(id), { recursive: true, force: true }).catch(() => {});
  }
}

const createSchema = z.object({
  ruc: z.string().regex(/^\d{10,13}$/, "RUC inválido"),
  documentType: z.number().int().refine(isDocumentTypeCode, "Tipo de comprobante desconocido"),
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
});

/** Empieza una descarga: la extensión la crea al detectar los resultados de "Consultar". */
extensionJobsRouter.post(
  "/jobs",
  asyncHandler(async (req, res) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten().fieldErrors });
      return;
    }
    const { ruc, documentType, year, month } = parsed.data;
    const now = new Date();
    const job = await prisma.sriInvoiceJob.create({
      data: {
        requestedById: req.user!.id,
        ruc,
        documentType,
        periodFromYear: year,
        periodFromMonth: month,
        periodToYear: year,
        periodToMonth: month,
        status: "RUNNING",
        origin: "EXTENSION",
        totalFound: 0,
        totalDownloaded: 0,
        startedAt: now,
        lastActivityAt: now,
      },
    });
    await fs.mkdir(workDirFor(job.id), { recursive: true });
    logger.info("[sri-extension] descarga iniciada", { jobId: job.id, ruc, year, month, documentType });
    res.status(201).json({ jobId: job.id });
  })
);

/**
 * Recibe un archivo (XML, PDF o resumen.csv) como cuerpo binario. `found` es
 * cuántos comprobantes lleva vistos la extensión, para mostrar el progreso.
 */
extensionJobsRouter.put(
  "/jobs/:jobId/files",
  express.raw({ type: "application/octet-stream", limit: "15mb" }),
  asyncHandler(async (req, res) => {
    const relPath = String(req.query.path ?? "");
    if (!FILE_PATH_RE.test(relPath)) {
      res.status(400).json({ error: "Ruta de archivo no permitida" });
      return;
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: "Archivo vacío" });
      return;
    }

    const job = await findRunningJob(req.params.jobId, req.user!.id);
    if (!job || job.status !== "RUNNING") {
      res.status(404).json({ error: "La descarga no existe o ya terminó" });
      return;
    }

    const dest = path.join(workDirFor(job.id), ...relPath.split("/"));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, req.body);

    const found = Number(req.query.found);
    await prisma.sriInvoiceJob.update({
      where: { id: job.id },
      data: {
        lastActivityAt: new Date(),
        ...(relPath.endsWith(".xml") ? { totalDownloaded: { increment: 1 } } : {}),
        ...(Number.isInteger(found) && found > (job.totalFound ?? 0) ? { totalFound: found } : {}),
      },
    });
    res.status(204).end();
  })
);

const completeSchema = z.object({
  totalFound: z.number().int().min(0),
  failedFiles: z.number().int().min(0).default(0),
  stoppedByUser: z.boolean().default(false),
});

/** Cierra la descarga: arma el .zip y la deja en "Completado". */
extensionJobsRouter.post(
  "/jobs/:jobId/complete",
  asyncHandler(async (req, res) => {
    const parsed = completeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten().fieldErrors });
      return;
    }
    const job = await findRunningJob(req.params.jobId, req.user!.id);
    if (!job || job.status !== "RUNNING") {
      res.status(404).json({ error: "La descarga no existe o ya terminó" });
      return;
    }

    const workDir = workDirFor(job.id);
    const zipPath = path.join(env.SRI_INVOICES_STORAGE_DIR, `${job.id}.zip`);
    await fs.mkdir(workDir, { recursive: true });
    await zipDirectory(workDir, zipPath);
    await fs.rm(workDir, { recursive: true, force: true });

    const notes: string[] = [];
    if (parsed.data.failedFiles) notes.push(`${parsed.data.failedFiles} archivo(s) no se pudieron descargar del SRI.`);
    if (parsed.data.stoppedByUser) notes.push("Detenida por el usuario antes de terminar.");

    await prisma.sriInvoiceJob.update({
      where: { id: job.id },
      data: {
        status: "COMPLETED",
        resultFilePath: zipPath,
        totalFound: Math.max(parsed.data.totalFound, job.totalFound ?? 0),
        errorMessage: notes.length ? notes.join(" ") : null,
        completedAt: new Date(),
        lastActivityAt: new Date(),
      },
    });
    logger.info("[sri-extension] descarga completada", { jobId: job.id, totalDownloaded: job.totalDownloaded });
    res.json({ jobId: job.id });
  })
);

/** La extensión no pudo seguir (sesión del SRI expirada, error de red...). */
extensionJobsRouter.post(
  "/jobs/:jobId/fail",
  asyncHandler(async (req, res) => {
    const message = String(req.body?.message ?? "La extensión no pudo completar la descarga").slice(0, 500);
    const job = await findRunningJob(req.params.jobId, req.user!.id);
    if (!job || job.status !== "RUNNING") {
      res.status(404).json({ error: "La descarga no existe o ya terminó" });
      return;
    }
    await prisma.sriInvoiceJob.update({
      where: { id: job.id },
      data: { status: "FAILED", errorMessage: message, completedAt: new Date() },
    });
    await fs.rm(workDirFor(job.id), { recursive: true, force: true }).catch(() => {});
    res.status(204).end();
  })
);
