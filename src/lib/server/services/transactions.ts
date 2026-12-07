import "server-only";
import { importTransactionsCsv, type ImportIssue, type ImportResult } from "@/lib/ingest/csv/profiles";
import { prisma } from "../db";
import { loadProfiles } from "../reference";
import { sha256Hex, storeFile } from "../storage";
import { audit, type Actor } from "../audit";
import { toDb } from "../convert";
import type { FuelTransaction } from "@/lib/domain/types";
import { discoverSites, discoveredMessage } from "./discover";

export interface TransactionImportOutcome {
  ok: boolean;
  importFileId?: string;
  fileName: string;
  profileCode: string | null;
  fleetGroup: string | null;
  rows: number;
  inserted: number;
  alreadyImported: number;
  skipped: number;
  issues: ImportIssue[];
  /** Set when the exact same file was uploaded before. */
  duplicateOfImportId?: string;
}

/**
 * Validate and commit a transaction export. All-or-nothing: if the file has
 * any ERROR (bad row, unknown profile, or a transaction that was imported
 * before with DIFFERENT values), nothing is written.
 */
export async function importTransactionFile(
  data: Uint8Array,
  fileName: string,
  fleetGroupOverride: string | null,
  actor: Actor,
): Promise<TransactionImportOutcome> {
  const sha = sha256Hex(data);
  const base = { fileName, profileCode: null, fleetGroup: null, rows: 0, inserted: 0, alreadyImported: 0, skipped: 0 };

  const existingFile = await prisma.importFile.findUnique({ where: { kind_sha256: { kind: "TRANSACTIONS", sha256: sha } } });
  if (existingFile) {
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
  const profiles = await loadProfiles();
  const r: ImportResult = importTransactionsCsv(text, { fileName, profiles, fleetGroupOverride });
  const issues = [...r.issues];

  // Compare with transactions already in the database (same profile + transaction number).
  let alreadyImported = 0;
  const fresh: FuelTransaction[] = [];
  if (r.profile && r.transactions.length) {
    const existing = await prisma.fuelTransaction.findMany({
      where: { profileCode: r.profile.code, externalId: { in: r.transactions.map((t) => t.externalId) } },
    });
    const byExt = new Map(existing.map((e) => [e.externalId, e]));
    for (const t of r.transactions) {
      const e = byExt.get(t.externalId);
      if (!e) {
        fresh.push(t);
        continue;
      }
      const exact =
        e.businessDate === t.businessDate &&
        e.depot === t.depot &&
        e.fleetGroup === t.fleetGroup &&
        t.litres.eq(e.litres.toString()) &&
        t.unitPrice.eq(e.unitPrice.toString()) &&
        t.amount.eq(e.amount.toString());
      if (exact) {
        alreadyImported++;
      } else {
        issues.push({
          row: t.sourceRow,
          severity: "ERROR",
          code: "CHANGED_SINCE_IMPORT",
          message: `Transaction ${t.externalId} was imported before with different values (date ${e.businessDate}, ${e.litres.toString()} L, R${e.amount.toString()}, ${e.fleetGroup ?? "no fleet group"}); now ${t.businessDate}, ${t.litres.toFixed()} L, R${t.amount.toFixed()}, ${t.fleetGroup ?? "no fleet group"}`,
        });
      }
    }
  }

  const ok = r.ok && !issues.some((i) => i.severity === "ERROR");
  const outcome: TransactionImportOutcome = {
    ok,
    fileName,
    profileCode: r.profile?.code ?? null,
    fleetGroup: r.fleetGroup,
    rows: r.transactions.length + r.skipped.length,
    inserted: 0,
    alreadyImported,
    skipped: r.skipped.length,
    issues,
  };
  if (!ok) {
    await audit(actor, "IMPORT_REJECTED", "ImportFile", null, { fileName, sha, errors: issues.filter((i) => i.severity === "ERROR").length });
    return outcome;
  }

  const storedPath = await storeFile(data, sha, ".csv");
  const file = await prisma.$transaction(async (tx) => {
    const f = await tx.importFile.create({
      data: {
        kind: "TRANSACTIONS",
        originalName: fileName,
        sha256: sha,
        sizeBytes: data.byteLength,
        storedPath,
        profileCode: r.profile!.code,
        fleetGroup: r.fleetGroup,
        rowCount: outcome.rows,
        insertedCount: fresh.length,
        duplicateCount: alreadyImported,
        skippedCount: r.skipped.length,
        issues: issues as object[],
        uploadedById: actor.id,
        uploadedBy: actor.username,
      },
    });
    if (fresh.length) {
      await tx.fuelTransaction.createMany({
        data: fresh.map((t) => ({
          importFileId: f.id,
          profileCode: t.profileCode,
          externalId: t.externalId,
          sourceRow: t.sourceRow,
          businessDate: t.businessDate,
          timestamp: t.timestamp,
          altBusinessDate: t.altBusinessDate,
          depot: t.depot,
          fleetGroup: t.fleetGroup,
          registration: t.registration,
          vehicle: t.vehicle,
          litres: toDb(t.litres),
          unitPrice: toDb(t.unitPrice),
          amount: toDb(t.amount),
          type: t.type,
          raw: { sourceRow: t.sourceRow },
        })),
      });
    }
    return f;
  });
  outcome.importFileId = file.id;
  outcome.inserted = fresh.length;
  await audit(actor, "IMPORT_TRANSACTIONS", "ImportFile", file.id, { fileName, sha, profile: outcome.profileCode, fleetGroup: outcome.fleetGroup, inserted: fresh.length, alreadyImported });
  for (const s of await discoverSites(actor)) outcome.issues.push({ row: 0, severity: "WARNING", code: "SITE_DISCOVERED", message: discoveredMessage(s) });
  return outcome;
}
