import "server-only";
import { compareWithAiRead, type CrossCheckDifference } from "@/lib/ingest/invoice/crosscheck";
import { prisma } from "./db";
import { getSetting } from "./settings";
import { readStoredFile } from "./storage";
import { aiReadInvoicePages } from "./ocr";
import { invoiceToDomain } from "./convert";
import { audit } from "./audit";
import { existingVersions } from "./services/invoices";

/**
 * Independent AI cross-check of every invoice.
 *
 * The AI re-reads the invoice PDF without seeing what the text parser read, and
 * every field is compared. Outcomes:
 *  - AGREED: a text-read invoice that passed every check may now be auto-confirmed.
 *  - DISAGREED: held for a person; an invoice the system had confirmed is re-opened.
 *  - FAILED (after MAX_ATTEMPTS): held for a person; a system-confirmed invoice is re-opened.
 * The AI never changes a figure and never clears a problem.
 */

export const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 2 * 60_000;
const POLL_MS = 20_000;
const SYSTEM = "system";

export interface CrossCheckRecord {
  model?: string;
  at: string;
  attempts: number;
  differences?: CrossCheckDifference[];
  error?: string;
}

const AUTO_CONFIRMED_BY = "system (PDF text and independent AI read agree; all checks pass)";
const isSystemConfirmed = (reviewedBy: string | null) => !!reviewedBy && reviewedBy.startsWith(SYSTEM);

/** Is the cross-check configured well enough to run at all? (No attempt is counted otherwise.) */
export async function crossCheckReady(): Promise<{ ready: boolean; reason?: string }> {
  const s = await getSetting("ocr");
  if (!s.crossCheckEnabled) return { ready: false, reason: "The AI cross-check is switched off in Settings" };
  if (!(s.crossCheckModel || s.model)) return { ready: false, reason: "No AI model is configured in Settings" };
  if (!s.apiKeyEncrypted) return { ready: false, reason: "No OpenRouter API key is stored in Settings" };
  return { ready: true };
}

/** Status a newly stored invoice starts with. */
export async function initialCrossCheckStatus(hasSourcePdf: boolean): Promise<"PENDING" | "SKIPPED"> {
  if (!hasSourcePdf) return "SKIPPED";
  return (await getSetting("ocr")).crossCheckEnabled ? "PENDING" : "SKIPPED";
}

async function reopen(id: string, number: string, why: string) {
  await prisma.invoice.update({
    where: { id },
    data: { reviewStatus: "PENDING", reviewedById: null, reviewedBy: SYSTEM, reviewedAt: new Date(), reviewNote: `Re-opened: ${why}` },
  });
  await audit(null, "INVOICE_REOPENED_BY_CROSSCHECK", "Invoice", id, { number, why });
}

export async function crossCheckInvoice(id: string): Promise<"AGREED" | "DISAGREED" | "FAILED" | "RETRY"> {
  const inv = await prisma.invoice.findUniqueOrThrow({ where: { id }, include: { lines: true, importFile: true } });
  if (!inv.importFile) throw new Error("The invoice has no source PDF to cross-check");
  const prev = (inv.crossCheck as CrossCheckRecord | null) ?? { at: "", attempts: 0 };
  const attempts = prev.attempts + 1;
  const at = new Date().toISOString();

  let read;
  try {
    const pdf = await readStoredFile(inv.importFile.storedPath);
    read = await aiReadInvoicePages(new Uint8Array(pdf), inv.sourcePages, "crosscheck");
  } catch (e) {
    const error = (e as Error).message;
    const final = attempts >= MAX_ATTEMPTS;
    await prisma.invoice.update({ where: { id }, data: { crossCheckStatus: final ? "FAILED" : "PENDING", crossCheck: { at, attempts, error } } });
    if (final) {
      await audit(null, "INVOICE_CROSSCHECK_FAILED", "Invoice", id, { number: inv.number, error, attempts });
      if (inv.reviewStatus === "CONFIRMED" && isSystemConfirmed(inv.reviewedBy)) {
        await reopen(id, inv.number, `the independent AI read could not be completed (${error}); it was confirmed automatically, so a person must now check it`);
      }
    }
    return final ? "FAILED" : "RETRY";
  }

  const differences = compareWithAiRead(invoiceToDomain(inv), read.result.invoices);
  const status = differences.length ? "DISAGREED" : "AGREED";
  await prisma.invoice.update({ where: { id }, data: { crossCheckStatus: status, crossCheck: { model: read.model, at, attempts, differences } as object } });
  await audit(null, status === "AGREED" ? "INVOICE_CROSSCHECK_AGREED" : "INVOICE_CROSSCHECK_DISAGREED", "Invoice", id, { number: inv.number, model: read.model, differences });

  if (status === "DISAGREED" && inv.reviewStatus === "CONFIRMED") {
    await reopen(id, inv.number, `the independent AI read disagrees on ${differences.map((d) => d.field).join(", ")}`);
  }
  if (status === "AGREED" && inv.reviewStatus === "PENDING" && inv.extractionMethod === "TEXT" && inv.reviewedBy === null) {
    const { autoConfirmTextInvoices } = await getSetting("validation");
    const others = (await existingVersions(inv.number, inv.supplierName, inv.supplierVatNumber)).filter((o) => o.id !== id);
    if (autoConfirmTextInvoices && (inv.checkIssues as unknown[]).length === 0 && others.length === 0) {
      await prisma.invoice.update({ where: { id }, data: { reviewStatus: "CONFIRMED", reviewedBy: AUTO_CONFIRMED_BY, reviewedAt: new Date() } });
      await audit(null, "INVOICE_AUTO_CONFIRMED", "Invoice", id, { number: inv.number });
    }
  }
  return status;
}

/** Invoices waiting for a cross-check attempt now. */
async function due(): Promise<string[]> {
  const rows = await prisma.invoice.findMany({
    where: { crossCheckStatus: "PENDING", reviewStatus: { in: ["PENDING", "CONFIRMED"] }, importFileId: { not: null } },
    select: { id: true, crossCheck: true },
    orderBy: { createdAt: "asc" },
  });
  const now = Date.now();
  return rows
    .filter((r) => {
      const c = r.crossCheck as CrossCheckRecord | null;
      return !c?.at || !c.error || now - Date.parse(c.at) >= RETRY_AFTER_MS;
    })
    .map((r) => r.id);
}

/** Work through every due invoice, one at a time. Returns how many were processed. */
export async function runCrossCheckQueue(): Promise<number> {
  if (!(await crossCheckReady()).ready) return 0;
  let n = 0;
  for (const id of await due()) {
    try {
      await crossCheckInvoice(id);
    } catch (e) {
      console.error(`[cross-check] invoice ${id}:`, e);
    }
    n++;
  }
  return n;
}

/** Ask for an invoice to be read again (e.g. after a correction or a failure). */
export async function requeueCrossCheck(id: string) {
  await prisma.invoice.update({ where: { id }, data: { crossCheckStatus: "PENDING", crossCheck: { at: "", attempts: 0 } } });
  kickCrossCheck();
}

/* ---------------- background worker ---------------- */

const g = globalThis as unknown as { __crossCheck?: { running: boolean; timer?: NodeJS.Timeout } };

/** Start processing now instead of waiting for the next poll. */
export function kickCrossCheck() {
  const state = (g.__crossCheck ??= { running: false });
  if (state.running) return;
  state.running = true;
  runCrossCheckQueue()
    .catch((e) => console.error("[cross-check] queue failed:", e))
    .finally(() => {
      state.running = false;
    });
}

export function startCrossCheckWorker() {
  const state = (g.__crossCheck ??= { running: false });
  if (state.timer) return;
  state.timer = setInterval(kickCrossCheck, POLL_MS);
  state.timer.unref?.();
  console.log(`[cross-check] worker started (every ${POLL_MS / 1000} s)`);
  kickCrossCheck();
}
