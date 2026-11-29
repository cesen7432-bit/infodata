import path from "path";
import fs from "fs/promises";
import { prisma } from "../db/prisma";
import { env } from "../config/env";
import { logger } from "../lib/logger";
import { enqueueSriInvoiceJob } from "../queue/sriInvoiceQueue";
import { DocumentTypeCode, Period } from "./types";

export interface CreateSriInvoiceJobParams {
  requestedById: string;
  ruc: string;
  password: string;
  documentType: DocumentTypeCode;
  from: Period;
  to: Period;
}

export async function createSriInvoiceJob(params: CreateSriInvoiceJobParams) {
  const job = await prisma.sriInvoiceJob.create({
    data: {
      requestedById: params.requestedById,
      ruc: params.ruc,
      documentType: params.documentType,
      periodFromYear: params.from.year,
      periodFromMonth: params.from.month,
      periodToYear: params.to.year,
      periodToMonth: params.to.month,
    },
  });

  // La contraseña solo viaja acá, hacia la cola — nunca se guarda en Postgres.
  await enqueueSriInvoiceJob({
    jobId: job.id,
    ruc: params.ruc,
    password: params.password,
    documentType: params.documentType,
    from: params.from,
    to: params.to,
  }).catch(async (err) => {
    logger.error("no se pudo encolar la descarga de comprobantes", { jobId: job.id, error: err.message });
    await prisma.sriInvoiceJob.update({
      where: { id: job.id },
      data: { status: "FAILED", errorMessage: "No se pudo encolar el job", completedAt: new Date() },
    });
  });

  return job;
}

export async function getSriInvoiceJob(jobId: string, requestedById: string) {
  const job = await prisma.sriInvoiceJob.findUnique({ where: { id: jobId } });
  if (!job || job.requestedById !== requestedById) return null;
  return job;
}

export async function listSriInvoiceJobs(requestedById: string) {
  return prisma.sriInvoiceJob.findMany({
    where: { requestedById },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      ruc: true,
      documentType: true,
      periodFromYear: true,
      periodFromMonth: true,
      periodToYear: true,
      periodToMonth: true,
      status: true,
      totalFound: true,
      totalDownloaded: true,
      errorMessage: true,
      origin: true,
      createdAt: true,
      completedAt: true,
    },
  });
}

/** Borra el .zip y la carpeta de trabajo de un job (si existen). */
async function removeJobFiles(job: { id: string; resultFilePath: string | null }): Promise<void> {
  if (job.resultFilePath) await fs.rm(job.resultFilePath, { force: true }).catch(() => {});
  await fs.rm(path.join(env.SRI_INVOICES_STORAGE_DIR, "_work", job.id), { recursive: true, force: true }).catch(() => {});
}

export class JobInProgressError extends Error {}

/**
 * Elimina una descarga del historial junto con su .zip. No se permite
 * mientras está "En curso": el worker o la extensión siguen escribiendo en ella.
 */
export async function deleteSriInvoiceJob(jobId: string, requestedById: string): Promise<boolean> {
  const job = await prisma.sriInvoiceJob.findUnique({ where: { id: jobId } });
  if (!job || job.requestedById !== requestedById) return false;
  if (job.status === "RUNNING") throw new JobInProgressError();

  await prisma.sriInvoiceJob.delete({ where: { id: job.id } });
  await removeJobFiles(job);
  return true;
}

/** Limpia de una vez todas las descargas fallidas del usuario. */
export async function deleteFailedSriInvoiceJobs(requestedById: string): Promise<number> {
  const jobs = await prisma.sriInvoiceJob.findMany({
    where: { requestedById, status: "FAILED" },
    select: { id: true, resultFilePath: true },
  });
  if (jobs.length === 0) return 0;
  await prisma.sriInvoiceJob.deleteMany({ where: { id: { in: jobs.map((j) => j.id) } } });
  await Promise.all(jobs.map(removeJobFiles));
  return jobs.length;
}
