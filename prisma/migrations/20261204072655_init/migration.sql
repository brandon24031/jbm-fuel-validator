-- CreateEnum
CREATE TYPE "ImportKind" AS ENUM ('TRANSACTIONS', 'INVOICES');

-- CreateEnum
CREATE TYPE "ExtractionMethod" AS ENUM ('TEXT', 'AI', 'MANUAL');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'CONFIRMED', 'REJECTED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('IN_REVIEW', 'APPROVED', 'SUPERSEDED');

-- CreateTable
CREATE TABLE "Role" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "system" BOOLEAN NOT NULL DEFAULT false,
    "permissions" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "email" TEXT,
    "passwordHash" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT true,
    "failedLogins" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT,
    "username" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT,
    "details" JSONB,
    "ip" TEXT,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "Setting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "Supplier" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAliases" TEXT[],
    "vatNumbers" TEXT[],
    "amountDecimals" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Site" (
    "id" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "invoiceReferenceTokens" TEXT[],
    "invoiceDescriptionTokens" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Site_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FleetAccount" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "invoiceCustomerAliases" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FleetAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExportProfile" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExportProfile_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "InvoiceTemplate" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoiceTemplate_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "MappingRule" (
    "id" TEXT NOT NULL,
    "profileCode" TEXT NOT NULL,
    "depotValue" TEXT NOT NULL,
    "fleetGroup" TEXT,
    "siteId" TEXT,
    "accountId" TEXT,
    "exclude" BOOLEAN NOT NULL DEFAULT false,
    "excludeReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MappingRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractPrice" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "price" DECIMAL(18,4) NOT NULL,
    "effectiveFrom" VARCHAR(10) NOT NULL,
    "effectiveTo" VARCHAR(10),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContractPrice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FuelCategory" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FuelCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategoryRule" (
    "id" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "field" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,

    CONSTRAINT "CategoryRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportFile" (
    "id" TEXT NOT NULL,
    "kind" "ImportKind" NOT NULL,
    "originalName" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storedPath" TEXT NOT NULL,
    "profileCode" TEXT,
    "fleetGroup" TEXT,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "insertedCount" INTEGER NOT NULL DEFAULT 0,
    "duplicateCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "issues" JSONB NOT NULL DEFAULT '[]',
    "uploadedById" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FuelTransaction" (
    "id" TEXT NOT NULL,
    "importFileId" TEXT NOT NULL,
    "profileCode" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "sourceRow" INTEGER NOT NULL,
    "businessDate" VARCHAR(10) NOT NULL,
    "timestamp" VARCHAR(19) NOT NULL,
    "altBusinessDate" VARCHAR(10),
    "depot" TEXT NOT NULL,
    "fleetGroup" TEXT,
    "registration" TEXT NOT NULL,
    "vehicle" TEXT NOT NULL,
    "litres" DECIMAL(18,4) NOT NULL,
    "unitPrice" DECIMAL(18,4) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "type" TEXT,
    "raw" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FuelTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL,
    "importFileId" TEXT,
    "number" TEXT NOT NULL,
    "documentTitle" TEXT NOT NULL,
    "isCopy" BOOLEAN NOT NULL DEFAULT false,
    "date" VARCHAR(10) NOT NULL,
    "dueDate" VARCHAR(10),
    "reference" TEXT NOT NULL,
    "supplierName" TEXT NOT NULL,
    "supplierVatNumber" TEXT,
    "customerName" TEXT NOT NULL,
    "customerVatNumber" TEXT,
    "totalDiscount" DECIMAL(18,4) NOT NULL,
    "totalExclusive" DECIMAL(18,4) NOT NULL,
    "totalVat" DECIMAL(18,4) NOT NULL,
    "grandTotal" DECIMAL(18,4) NOT NULL,
    "amountDecimals" INTEGER NOT NULL,
    "sourcePages" INTEGER[],
    "extractionMethod" "ExtractionMethod" NOT NULL,
    "reviewStatus" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "checkIssues" JSONB NOT NULL DEFAULT '[]',
    "aiRaw" JSONB,
    "reviewedById" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceLine" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "unitPrice" DECIMAL(18,4) NOT NULL,
    "discountPercent" DECIMAL(9,4) NOT NULL,
    "vatPercent" DECIMAL(9,4) NOT NULL,
    "exclTotal" DECIMAL(18,4) NOT NULL,
    "inclTotal" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "InvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoicePageFailure" (
    "id" TEXT NOT NULL,
    "importFileId" TEXT NOT NULL,
    "pageNumber" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "errors" JSONB NOT NULL,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "invoiceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoicePageFailure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ValidationBatch" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "periodFrom" VARCHAR(10) NOT NULL,
    "periodTo" VARCHAR(10) NOT NULL,
    "scope" JSONB NOT NULL,
    "status" "BatchStatus" NOT NULL DEFAULT 'IN_REVIEW',
    "version" INTEGER NOT NULL DEFAULT 1,
    "previousId" TEXT,
    "settingsSnapshot" JSONB NOT NULL,
    "referenceSnapshot" JSONB NOT NULL,
    "inputSummary" JSONB NOT NULL,
    "totals" JSONB NOT NULL,
    "integrity" JSONB NOT NULL,
    "integrityOk" BOOLEAN NOT NULL,
    "runById" TEXT NOT NULL,
    "runBy" TEXT NOT NULL,
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,

    CONSTRAINT "ValidationBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BatchMatch" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "businessDate" VARCHAR(10) NOT NULL,
    "supplierId" TEXT NOT NULL,
    "supplierName" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "siteName" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "issues" TEXT[],
    "transactionCount" INTEGER NOT NULL,
    "transactionLitres" DECIMAL(18,4) NOT NULL,
    "transactionUnitPrice" DECIMAL(18,4),
    "transactionAmountSum" DECIMAL(18,4) NOT NULL,
    "expectedAmount" DECIMAL(18,4),
    "amountDecimals" INTEGER NOT NULL,
    "invoiceId" TEXT,
    "invoiceNumber" TEXT,
    "invoiceLineId" TEXT,
    "invoiceQuantity" DECIMAL(18,4),
    "invoiceUnitPrice" DECIMAL(18,4),
    "invoiceDiscountPercent" DECIMAL(9,4),
    "invoiceExclTotal" DECIMAL(18,4),
    "invoiceInclTotal" DECIMAL(18,4),
    "contractPrice" DECIMAL(18,4),
    "litreVariance" DECIMAL(18,4),
    "amountVariance" DECIMAL(18,4),
    "categorySplit" JSONB NOT NULL,
    "diagnostics" JSONB NOT NULL,

    CONSTRAINT "BatchMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BatchTransaction" (
    "batchId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "matchKey" TEXT,
    "categoryId" TEXT,
    "bucket" TEXT NOT NULL,
    "note" TEXT,

    CONSTRAINT "BatchTransaction_pkey" PRIMARY KEY ("batchId","transactionId")
);

-- CreateTable
CREATE TABLE "BatchException" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "transactionIds" TEXT[],
    "invoiceId" TEXT,
    "invoiceLineIds" TEXT[],
    "matchKey" TEXT,
    "holdsRecords" BOOLEAN NOT NULL,
    "resolution" TEXT NOT NULL DEFAULT 'OPEN',
    "resolutionNote" TEXT,
    "resolvedById" TEXT,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "BatchException_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Role_name_key" ON "Role"("name");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_at_idx" ON "AuditLog"("at");

-- CreateIndex
CREATE INDEX "AuditLog_entity_entityId_idx" ON "AuditLog"("entity", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "FleetAccount_code_key" ON "FleetAccount"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ImportFile_kind_sha256_key" ON "ImportFile"("kind", "sha256");

-- CreateIndex
CREATE INDEX "FuelTransaction_businessDate_idx" ON "FuelTransaction"("businessDate");

-- CreateIndex
CREATE UNIQUE INDEX "FuelTransaction_profileCode_externalId_key" ON "FuelTransaction"("profileCode", "externalId");

-- CreateIndex
CREATE INDEX "Invoice_number_idx" ON "Invoice"("number");

-- CreateIndex
CREATE INDEX "Invoice_date_idx" ON "Invoice"("date");

-- CreateIndex
CREATE UNIQUE INDEX "ValidationBatch_number_key" ON "ValidationBatch"("number");

-- CreateIndex
CREATE INDEX "BatchMatch_batchId_status_idx" ON "BatchMatch"("batchId", "status");

-- CreateIndex
CREATE INDEX "BatchException_batchId_severity_idx" ON "BatchException"("batchId", "severity");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Site" ADD CONSTRAINT "Site_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MappingRule" ADD CONSTRAINT "MappingRule_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MappingRule" ADD CONSTRAINT "MappingRule_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FleetAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractPrice" ADD CONSTRAINT "ContractPrice_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractPrice" ADD CONSTRAINT "ContractPrice_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FleetAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoryRule" ADD CONSTRAINT "CategoryRule_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "FuelCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelTransaction" ADD CONSTRAINT "FuelTransaction_importFileId_fkey" FOREIGN KEY ("importFileId") REFERENCES "ImportFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_importFileId_fkey" FOREIGN KEY ("importFileId") REFERENCES "ImportFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePageFailure" ADD CONSTRAINT "InvoicePageFailure_importFileId_fkey" FOREIGN KEY ("importFileId") REFERENCES "ImportFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchMatch" ADD CONSTRAINT "BatchMatch_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ValidationBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchTransaction" ADD CONSTRAINT "BatchTransaction_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ValidationBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchException" ADD CONSTRAINT "BatchException_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ValidationBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
