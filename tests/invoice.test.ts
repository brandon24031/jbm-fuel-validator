import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseInvoicePdf } from "@/lib/ingest/invoice";
import { parseDmyDate } from "@/lib/ingest/invoice/template";
import { HAS_SAMPLE } from "./helpers";

const DIR = join(__dirname, "..", "sample_data", "invoices");
const load = (name: string) => new Uint8Array(readFileSync(join(DIR, name)));

describe("invoice PDF parsing (text path)", () => {
  it.skipIf(!HAS_SAMPLE)("parses every page of every sample PDF and every invoice passes its arithmetic checks", async () => {
    for (const file of readdirSync(DIR).filter((f) => f.endsWith(".pdf"))) {
      const r = await parseInvoicePdf(load(file), file);
      const failed = r.pages.filter((p) => p.status !== "PARSED");
      expect(failed, `${file}: ${JSON.stringify(failed)}`).toEqual([]);
      expect(r.invoices.length).toBe(r.pages.length);
      for (const inv of r.invoices) expect(r.checks[inv.id], `${file} ${inv.number}`).toEqual([]);
    }
  });

  it.skipIf(!HAS_SAMPLE)("extracts exact values from the 26/11/2026 invoices, including the wrapped quantity", async () => {
    const r = await parseInvoicePdf(load("ilovepdf_merged - 2026-11-27T111652.151.pdf"), "x.pdf");
    const summary = r.invoices.map((i) => ({
      number: i.number,
      date: i.date,
      reference: i.reference,
      supplier: i.supplierName,
      supplierVat: i.supplierVatNumber,
      customer: i.customerName,
      qty: i.lines[0]!.quantity.toFixed(),
      price: i.lines[0]!.unitPrice.toFixed(),
      total: i.grandTotal.toFixed(i.amountDecimals),
      dp: i.amountDecimals,
      lines: i.lines.length,
    }));
    expect(summary).toEqual([
      { number: "INV0004720", date: "2026-11-26", reference: "MIDDELBURG - 26/11/2026", supplier: "MIDDELBURG TRUCKSTOP (PTY) LTD", supplierVat: "464032475", customer: "KALAHARI AUTOFORCE PTY LTD", qty: "250", price: "30.52", total: "7630.00", dp: 2, lines: 1 },
      { number: "INV0004721", date: "2026-11-26", reference: "MIDDELBURG - 26/11/2026", supplier: "MIDDELBURG TRUCKSTOP (PTY) LTD", supplierVat: "464032475", customer: "AUTOFORCE (QUADS)", qty: "3771.93", price: "30.77", total: "116062.29", dp: 2, lines: 1 },
      { number: "INV0037199", date: "2026-11-26", reference: "KURUMAN - 26/11/2026", supplier: "JBM FUELS", supplierVat: "4910313404", customer: "AUTOFORCE COMBINED", qty: "6614.66", price: "30.72", total: "203202.3552", dp: 4, lines: 1 },
      { number: "INV0037200", date: "2026-11-26", reference: "KURUMAN - 26/11/2026", supplier: "JBM FUELS", supplierVat: "4910313404", customer: "AUTOFORCE (QUADS)", qty: "3361.71", price: "30.97", total: "104112.1587", dp: 4, lines: 1 },
      { number: "INV0037217", date: "2026-11-26", reference: "MARKMAN - 26/11/2026", supplier: "JBM FUELS", supplierVat: "4910313404", customer: "AUTOFORCE COMBINED", qty: "1398.58", price: "29.76", total: "41621.7408", dp: 4, lines: 1 },
      { number: "INV0037218", date: "2026-11-26", reference: "MARKMAN - 26/11/2026", supplier: "JBM FUELS", supplierVat: "4910313404", customer: "AUTOFORCE (QUADS)", qty: "25880.4", price: "30.01", total: "776670.8040", dp: 4, lines: 1 },
      { number: "INV0037219", date: "2026-11-26", reference: "MARKMAN - 26/11/2026", supplier: "JBM FUELS", supplierVat: "4910313404", customer: "AUTOFORCE SUBCONTRACTORS", qty: "500", price: "29.76", total: "14880.0000", dp: 4, lines: 1 },
    ]);
  });

  it.skipIf(!HAS_SAMPLE)("joins a reference that wraps onto two lines", async () => {
    const r = await parseInvoicePdf(load("ilovepdf_merged - 2026-11-24T091710.609.pdf"), "x.pdf");
    expect(r.invoices[0]!.reference).toBe("MIDDELBURG RPS - 23/11/2026");
    expect(r.invoices[5]!.lines[0]!.quantity.toFixed()).toBe("13347.77");
  });

  it("validates calendar dates strictly", () => {
    expect(parseDmyDate("26/11/2026")).toBe("2026-11-26");
    expect(parseDmyDate("31/11/2026")).toBeNull();
    expect(parseDmyDate("11-26-2026")).toBeNull();
  });
});
