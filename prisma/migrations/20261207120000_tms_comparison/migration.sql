-- v3: TMS -> FMS/RPS -> invoice comparison.
-- TMS exports are stored as TmsRecord rows; sites learn which TMS station names they are.

-- AlterEnum
ALTER TYPE "ImportKind" ADD VALUE 'TMS';

-- AlterTable
ALTER TABLE "Site" ADD COLUMN     "tmsStationNames" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "TmsRecord" (
    "id" TEXT NOT NULL,
    "importFileId" TEXT NOT NULL,
    "sourceRow" INTEGER NOT NULL,
    "fleetNumber" TEXT NOT NULL,
    "registration" TEXT NOT NULL,
    "regKey" TEXT NOT NULL,
    "controller" TEXT NOT NULL,
    "driver" TEXT NOT NULL,
    "employeeNumber" TEXT NOT NULL,
    "date" VARCHAR(10) NOT NULL,
    "dateTime" VARCHAR(19) NOT NULL,
    "hasTime" BOOLEAN NOT NULL,
    "station" TEXT NOT NULL,
    "litres" DECIMAL(18,4) NOT NULL,
    "previousOdometer" DECIMAL(18,2),
    "currentOdometer" DECIMAL(18,2),
    "fuelPrice" DECIMAL(18,4),
    "fuelCost" DECIMAL(18,4),
    "company" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "capturedAt" VARCHAR(19) NOT NULL,
    "updatedAt" VARCHAR(19),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TmsRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TmsRecord_date_idx" ON "TmsRecord"("date");

-- CreateIndex
CREATE INDEX "TmsRecord_regKey_idx" ON "TmsRecord"("regKey");

-- AddForeignKey
ALTER TABLE "TmsRecord" ADD CONSTRAINT "TmsRecord_importFileId_fkey" FOREIGN KEY ("importFileId") REFERENCES "ImportFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Seed station names for the seeded sites (editable under Reference data). "JBM PE" is both
-- Markman Ranger Road (RPS) and PE Katanga (FMS).
UPDATE "Site" SET "tmsStationNames" = ARRAY['JBM Kuruman [JBMK]'] WHERE "id" = 'KURUMAN' AND "tmsStationNames" = ARRAY[]::TEXT[];
UPDATE "Site" SET "tmsStationNames" = ARRAY['JBM PE [JBMP]'] WHERE "id" IN ('MARKMAN', 'PE_KATANGA') AND "tmsStationNames" = ARRAY[]::TEXT[];
UPDATE "Site" SET "tmsStationNames" = ARRAY['JBM Middelburg [JBMM]'] WHERE "id" = 'MIDDELBURG' AND "tmsStationNames" = ARRAY[]::TEXT[];

-- Middelburg was on FMS as "Middelburg Truckstop" until 20/11/2026, then moved to RPS ("Middelburg"): same site.
INSERT INTO "MappingRule" ("id", "profileCode", "depotValue", "fleetGroup", "siteId", "accountId", "exclude")
SELECT 'FMS_MIDDELBURG_TRUCKSTOP', 'FMS', 'Middelburg Truckstop', NULL, 'MIDDELBURG', NULL, false
WHERE EXISTS (SELECT 1 FROM "Site" WHERE "id" = 'MIDDELBURG')
  AND NOT EXISTS (SELECT 1 FROM "MappingRule" WHERE "profileCode" = 'FMS' AND upper(trim("depotValue")) = 'MIDDELBURG TRUCKSTOP');

-- The FMS export lists account payments ("Payment" in the Depot column, one column short) between the fills:
-- skip them as not fuel instead of rejecting the file.
UPDATE "ExportProfile"
SET "config" = jsonb_set("config", '{skipRows}', '[{"column":"Depot","equals":["Payment"],"reason":"Account payment (funds top-up), not a fuel sale"}]'::jsonb)
WHERE "code" = 'FMS' AND NOT ("config" ? 'skipRows');

-- Sites are created automatically for depots / TMS stations seen in imported data (src/lib/reference/discover.ts;
-- keep the two in step). Their placeholder supplier has no VAT number or name, so no invoice is matched to it.
ALTER TABLE "Site" ADD COLUMN "needsSetup" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Site" ADD COLUMN "discoveredFrom" TEXT;

INSERT INTO "Supplier" ("id", "name", "nameAliases", "vatNumbers", "updatedAt")
SELECT 'UNASSIGNED', 'Not set yet (new site)', ARRAY[]::TEXT[], ARRAY[]::TEXT[], now()
WHERE NOT EXISTS (SELECT 1 FROM "Supplier" WHERE "id" = 'UNASSIGNED');

-- Depots already imported that no mapping rule covers get their site now.
CREATE TEMP TABLE "_discovered" AS
SELECT DISTINCT ON (k) k, "profileCode", trim("depot") AS depot, substr(md5(k), 1, 12) AS h
FROM (
  SELECT t."profileCode", t."depot", t."profileCode" || '|' || upper(btrim(regexp_replace(t."depot", '\s+', ' ', 'g'))) AS k
  FROM "FuelTransaction" t
  WHERE btrim(t."depot") <> ''
) d
WHERE NOT EXISTS (
  SELECT 1 FROM "MappingRule" r
  WHERE r."profileCode" = d."profileCode"
    AND upper(btrim(regexp_replace(r."depotValue", '\s+', ' ', 'g'))) = upper(btrim(regexp_replace(d."depot", '\s+', ' ', 'g')))
)
ORDER BY k, depot;

INSERT INTO "Site" ("id", "supplierId", "name", "invoiceReferenceTokens", "invoiceDescriptionTokens", "tmsStationNames", "needsSetup", "discoveredFrom", "updatedAt")
SELECT 'NEW_' || h, 'UNASSIGNED', depot, ARRAY[]::TEXT[], ARRAY[]::TEXT[], ARRAY[]::TEXT[], true, "profileCode" || ' depot "' || depot || '"', now()
FROM "_discovered"
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "MappingRule" ("id", "profileCode", "depotValue", "fleetGroup", "siteId", "accountId", "exclude")
SELECT 'NEWMAP_' || h, "profileCode", depot, NULL, 'NEW_' || h, NULL, false
FROM "_discovered"
ON CONFLICT ("id") DO NOTHING;

DROP TABLE "_discovered";
