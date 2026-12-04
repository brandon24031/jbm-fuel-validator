import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { importTransactionsCsv, type ExportProfile } from "@/lib/ingest/csv/profiles";
import { parseInvoicePdf } from "@/lib/ingest/invoice";
import type { FuelTransaction, Invoice } from "@/lib/domain/types";

export const SAMPLE = join(__dirname, "..", "sample_data");
export const CSV_DIR = join(SAMPLE, "application_export");
export const PDF_DIR = join(SAMPLE, "invoices");
/** The real sample data is kept out of the public repository; tests that need it skip without it. */
export const HAS_SAMPLE = existsSync(CSV_DIR) && existsSync(PDF_DIR);

export function loadSampleTransactions(profiles?: ExportProfile[]): FuelTransaction[] {
  const all: FuelTransaction[] = [];
  for (const f of readdirSync(CSV_DIR).filter((x) => x.endsWith(".csv")).sort()) {
    const r = importTransactionsCsv(readFileSync(join(CSV_DIR, f), "utf8"), { fileName: f, profiles });
    if (!r.ok) throw new Error(`${f}: ${JSON.stringify(r.issues.filter((i) => i.severity === "ERROR"))}`);
    all.push(...r.transactions);
  }
  return all;
}

export async function loadSampleInvoices(): Promise<Invoice[]> {
  const all: Invoice[] = [];
  for (const f of readdirSync(PDF_DIR).filter((x) => x.endsWith(".pdf")).sort()) {
    const r = await parseInvoicePdf(new Uint8Array(readFileSync(join(PDF_DIR, f))), f);
    all.push(...r.invoices);
  }
  return all;
}
