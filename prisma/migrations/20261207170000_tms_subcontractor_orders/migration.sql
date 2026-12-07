-- Subcontractor diesel orders from the TMS (a second kind of TMS record).
ALTER TABLE "TmsRecord" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'FLEET';
ALTER TABLE "TmsRecord" ADD COLUMN "orderNumber" TEXT;
ALTER TABLE "TmsRecord" ADD COLUMN "subcontractor" TEXT;
ALTER TABLE "TmsRecord" ADD COLUMN "client" TEXT;
ALTER TABLE "TmsRecord" ADD COLUMN "orderStatus" TEXT;
ALTER TABLE "TmsRecord" ADD COLUMN "orderedLitres" DECIMAL(18,4);
ALTER TABLE "TmsRecord" ADD COLUMN "transactionRef" TEXT;
ALTER TABLE "TmsRecord" ADD COLUMN "fillOrderNumber" TEXT;
CREATE INDEX "TmsRecord_kind_transactionRef_idx" ON "TmsRecord"("kind", "transactionRef");
CREATE INDEX "TmsRecord_kind_orderNumber_idx" ON "TmsRecord"("kind", "orderNumber");
