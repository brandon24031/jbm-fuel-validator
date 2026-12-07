-- v3 removes the previous workflow: validation batches (with their approvals and exception notes), batch
-- reports and AI set-up suggestions. The comparison (TMS -> FMS/RPS -> invoices) replaces them.
-- Their history stays in the audit log; the pre-removal backup holds the tables.

-- DropForeignKey
ALTER TABLE "BatchMatch" DROP CONSTRAINT "BatchMatch_batchId_fkey";
ALTER TABLE "BatchTransaction" DROP CONSTRAINT "BatchTransaction_batchId_fkey";
ALTER TABLE "BatchException" DROP CONSTRAINT "BatchException_batchId_fkey";

-- DropTable
DROP TABLE "ValidationBatch";
DROP TABLE "BatchMatch";
DROP TABLE "BatchTransaction";
DROP TABLE "BatchException";
DROP TABLE "AiSuggestion";

-- DropEnum
DROP TYPE "BatchStatus";

-- Permissions that no longer exist
UPDATE "Role" SET "permissions" = array_remove(array_remove(array_remove("permissions", 'batches.run'), 'exceptions.resolve'), 'batches.approve');
UPDATE "Role" SET "description" = 'Maintains reference data; uploads and reviews' WHERE "name" = 'Approver' AND "description" = 'Validates and approves batches; maintains reference data';
UPDATE "Role" SET "description" = 'Uploads data and reviews invoices' WHERE "name" = 'Validator' AND "description" = 'Uploads data, reviews invoices and runs batches';

-- The AI set-up suggestions switch
UPDATE "Setting" SET "value" = "value" - 'assistEnabled' WHERE "key" = 'ocr';

-- Settings of the removed approval step
UPDATE "Setting" SET "value" = "value" - 'allowSelfApproval' WHERE "key" = 'validation';
