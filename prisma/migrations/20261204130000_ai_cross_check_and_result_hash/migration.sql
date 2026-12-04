-- v2 step 2: independent AI cross-check of every invoice + batch result fingerprint.
CREATE TYPE "CrossCheckStatus" AS ENUM ('PENDING', 'AGREED', 'DISAGREED', 'FAILED', 'SKIPPED');

ALTER TABLE "Invoice" ADD COLUMN "crossCheckStatus" "CrossCheckStatus" NOT NULL DEFAULT 'SKIPPED';
ALTER TABLE "Invoice" ADD COLUMN "crossCheck" JSONB;
CREATE INDEX "Invoice_crossCheckStatus_idx" ON "Invoice"("crossCheckStatus");

-- Every invoice already stored that has a source PDF is queued for the cross-check,
-- including the ones auto-confirmed by v1 (re-opened if the AI read disagrees).
UPDATE "Invoice" SET "crossCheckStatus" = 'PENDING'
WHERE "importFileId" IS NOT NULL AND "reviewStatus" IN ('PENDING', 'CONFIRMED');

ALTER TABLE "ValidationBatch" ADD COLUMN "resultHash" TEXT;
