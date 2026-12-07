import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { importTransactionsCsv, type ExportProfile } from "@/lib/ingest/csv/profiles";
import { parseInvoicePdf } from "@/lib/ingest/invoice";
import type { FuelTransaction, Invoice } from "@/lib/domain/types";
import type { TmsRecord } from "@/lib/ingest/tms";
import { importSubcontractorOrdersCsv, mergeOrders } from "@/lib/ingest/subcontractorOrders";

export const SAMPLE = join(__dirname, "..", "sample_data");
export const CSV_DIR = join(SAMPLE, "application_export");
export const PDF_DIR = join(SAMPLE, "invoices");
/** The real sample data is kept out of the public repository; tests that need it skip without it. */
export const HAS_SAMPLE = existsSync(CSV_DIR) && existsSync(PDF_DIR);

export function loadSampleTransactions(profiles?: ExportProfile[]): FuelTransaction[] {
  // Exports overlap (a month export repeats the days of a weekly one). Like the database import, a transaction
  // already loaded with the same values is skipped; the same transaction number with different values is an error.
  const byId = new Map<string, FuelTransaction>();
  for (const f of readdirSync(CSV_DIR).filter((x) => x.endsWith(".csv")).sort()) {
    const r = importTransactionsCsv(readFileSync(join(CSV_DIR, f), "utf8"), { fileName: f, profiles });
    if (!r.ok) throw new Error(`${f}: ${JSON.stringify(r.issues.filter((i) => i.severity === "ERROR"))}`);
    for (const t of r.transactions) {
      const prev = byId.get(t.id);
      if (!prev) byId.set(t.id, t);
      else if (prev.businessDate !== t.businessDate || prev.depot !== t.depot || prev.fleetGroup !== t.fleetGroup || !prev.litres.eq(t.litres) || !prev.amount.eq(t.amount))
        throw new Error(`${f}: transaction ${t.id} differs from ${prev.sourceFile}`);
    }
  }
  return [...byId.values()];
}

export async function loadSampleInvoices(): Promise<Invoice[]> {
  const all: Invoice[] = [];
  for (const f of readdirSync(PDF_DIR).filter((x) => x.endsWith(".pdf")).sort()) {
    const r = await parseInvoicePdf(new Uint8Array(readFileSync(join(PDF_DIR, f))), f);
    all.push(...r.invoices);
  }
  return all;
}

export const ORDERS_DIR = join(SAMPLE, "TMS_Subbies");

/** The subcontractor order exports, merged the way the import does (each file against what is stored so far). */
export function loadSampleOrders(): TmsRecord[] {
  let stored: TmsRecord[] = [];
  for (const f of readdirSync(ORDERS_DIR).filter((x) => x.endsWith(".csv")).sort()) {
    const r = importSubcontractorOrdersCsv(readFileSync(join(ORDERS_DIR, f), "utf8"), f);
    if (!r.ok) throw new Error(`${f}: ${JSON.stringify(r.issues.filter((i) => i.severity === "ERROR"))}`);
    const m = mergeOrders(stored, r.records.map((x) => ({ ...x, id: `${f}:${x.sourceRow}` })));
    stored = [...stored.filter((x) => !m.remove.includes(x.id)), ...m.keep];
  }
  return stored;
}

/** First and last invoice date (what the loader passes as invoiceCoverage). */
export function invoiceRange(invoices: Invoice[]): { from: string; to: string } | null {
  const d = invoices.map((i) => i.date).sort();
  return d.length ? { from: d[0]!, to: d.at(-1)! } : null;
}
