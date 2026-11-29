-- AlterTable
ALTER TABLE "Session" ADD COLUMN "client" TEXT NOT NULL DEFAULT 'web';

-- AlterTable
ALTER TABLE "MfaChallenge" ADD COLUMN "client" TEXT NOT NULL DEFAULT 'web';

-- AlterTable
ALTER TABLE "SriInvoiceJob" ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'SERVER',
ADD COLUMN "lastActivityAt" TIMESTAMP(3);
