import "server-only";
import { discoverSites, discoveredMessage } from "./discover";
import { importTmsCsv } from "@/lib/ingest/tms";
import type { ImportIssue } from "@/lib/ingest/csv/profiles";
import { prisma } from "../db";
import { sha256Hex, storeFile } from "../storage";
import { audit, type Actor } from "../audit";
import { toDb, toDbOrNull } from "../convert";

export interface TmsImportOutcome {
  ok: boolean;
  importFileId?: string;
  fileName: string;
  profileCode: "TMS";
  fleetGroup: null;
  rows: number;
  inserted: number;
  /** TMS records from earlier imports, dated inside this file's date range, that this file replaced */
  replaced: number;
  alreadyImported: number;
  skipped: number;
  from: string | null;
  to: string | null;
  issues: ImportIssue[];
  duplicateOfImportId?: string;
}

/**
 * Import a TMS diesel summary export. All-or-nothing: a file with any ERROR saves nothing.
 * The TMS is the master record and fills are corrected there, so the file REPLACES every TMS record
 * dated from its first to its last date (re-importing a corrected export is safe; nothing is counted twice).
 */
export async function importTmsFile(data: Uint8Array, fileName: string, actor: Actor): Promise<TmsImportOutcome> {
  const sha = sha256Hex(data);
  const base = { fileName, profileCode: "TMS" as const, fleetGroup: null, rows: 0, inserted: 0, replaced: 0, alreadyImported: 0, skipped: 0, from: null, to: null };
  const existingFile = await prisma.importFile.findUnique({ where: { kind_sha256: { kind: "TMS", sha256: sha } } });
  // The same file again is refused while all its fills are still the current ones. If a later import replaced
  // some of them, importing it again is a deliberate restore: its fills replace the later ones for its dates.
  const stillCurrent = existingFile ? await prisma.tmsRecord.count({ where: { importFileId: existingFile.id } }) : 0;
  if (existingFile && stillCurrent >= existingFile.rowCount) {
    return {
      ...base,
      ok: false,
      duplicateOfImportId: existingFile.id,
      issues: [{ row: 0, severity: "ERROR", code: "FILE_ALREADY_IMPORTED", message: `This exact file was already imported on ${existingFile.uploadedAt.toLocaleString("en-ZA")} by ${existingFile.uploadedBy} as "${existingFile.originalName}"` }],
    };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    text = new TextDecoder("windows-1252").decode(data);
  }
  const r = importTmsCsv(text, fileName);
  const outcome: TmsImportOutcome = { ...base, ok: r.ok, rows: r.records.length, from: r.from, to: r.to, issues: [...r.issues] };
  if (!r.ok || !r.from || !r.to) {
    outcome.ok = false;
    await audit(actor, "IMPORT_REJECTED", "ImportFile", null, { fileName, sha, kind: "TMS", errors: r.issues.filter((i) => i.severity === "ERROR").length });
    return outcome;
  }

  const storedPath = await storeFile(data, sha, ".csv");
  const { file, replaced } = await prisma.$transaction(
    async (tx) => {
      const del = await tx.tmsRecord.deleteMany({ where: { date: { gte: r.from!, lte: r.to! } } });
      if (del.count) {
        outcome.issues.push({ row: 0, severity: "INFO", code: "TMS_REPLACED", message: `Replaced ${del.count} TMS fill(s) from earlier import(s) dated ${r.from} to ${r.to}` });
      }
      const fileData = {
        kind: "TMS" as const,
        originalName: fileName,
        sha256: sha,
        sizeBytes: data.byteLength,
        storedPath,
        profileCode: "TMS",
        rowCount: r.records.length,
        insertedCount: r.records.length,
        duplicateCount: del.count,
        skippedCount: 0,
        issues: outcome.issues as object[],
        uploadedById: actor.id,
        uploadedBy: actor.username,
      };
      // A restore reuses the file's own import record (one record per distinct file).
      const f = existingFile
        ? await tx.importFile.update({ where: { id: existingFile.id }, data: { ...fileData, uploadedAt: new Date() } })
        : await tx.importFile.create({ data: fileData });
      const BATCH = 2000;
      for (let i = 0; i < r.records.length; i += BATCH) {
        await tx.tmsRecord.createMany({
          data: r.records.slice(i, i + BATCH).map((t) => ({
            importFileId: f.id,
            sourceRow: t.sourceRow,
            fleetNumber: t.fleetNumber,
            registration: t.registration,
            regKey: t.regKey,
            controller: t.controller,
            driver: t.driver,
            employeeNumber: t.employeeNumber,
            date: t.date,
            dateTime: t.dateTime,
            hasTime: t.hasTime,
            station: t.station,
            litres: toDb(t.litres),
            previousOdometer: toDbOrNull(t.previousOdometer),
            currentOdometer: toDbOrNull(t.currentOdometer),
            fuelPrice: toDbOrNull(t.fuelPrice),
            fuelCost: toDbOrNull(t.fuelCost),
            company: t.company,
            source: t.source,
            capturedAt: t.capturedAt,
            updatedAt: t.updatedAt,
          })),
        });
      }
      return { file: f, replaced: del.count };
    },
    { timeout: 120_000 },
  );
  outcome.importFileId = file.id;
  outcome.inserted = r.records.length;
  outcome.replaced = replaced;
  await audit(actor, existingFile ? "IMPORT_TMS_RESTORED" : "IMPORT_TMS", "ImportFile", file.id, { fileName, sha, from: r.from, to: r.to, inserted: r.records.length, replaced });
  for (const s of await discoverSites(actor)) outcome.issues.push({ row: 0, severity: "WARNING", code: "SITE_DISCOVERED", message: discoveredMessage(s) });
  return outcome;
}
