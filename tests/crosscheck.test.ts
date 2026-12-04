import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/money";
import { compareWithAiRead, type AiInvoice } from "@/lib/ingest/invoice/crosscheck";
import { reconcile } from "@/lib/reconcile/engine";
import { DEFAULT_SETTINGS, SEED_REFERENCE } from "@/lib/reference/seed";
import type { Invoice } from "@/lib/domain/types";
import { HAS_SAMPLE, loadSampleInvoices } from "./helpers";

const D = (s: string) => new Decimal(s);

const stored = (): Invoice => ({
  id: "i1",
  number: "INV0037120",
  documentTitle: "TAX INVOICE",
  isCopy: false,
  date: "2026-11-26",
  dueDate: null,
  reference: "KURUMAN 26/11/2026",
  supplierName: "JBM FUELS",
  supplierVatNumber: "4910313404",
  customerName: "AUTOFORCE COMBINED",
  customerVatNumber: null,
  totalDiscount: D("0"),
  totalExclusive: D("3072.00"),
  totalVat: D("460.80"),
  grandTotal: D("3532.80"),
  amountDecimals: 2,
  lines: [{ id: "l1", lineNo: 1, description: "KURUMAN DEPOT DIESEL", quantity: D("100.00"), unitPrice: D("30.72"), discountPercent: D("0"), vatPercent: D("15"), exclTotal: D("3072.00"), inclTotal: D("3532.80") }],
  sourceFile: "f.pdf",
  sourcePages: [1],
  extractionMethod: "TEXT",
});

/** What the AI returns for the same invoice (numbers as printed, cleaned). */
const aiRead = (over: Partial<AiInvoice> = {}, line: Partial<AiInvoice["lines"][number]> = {}): AiInvoice => ({
  number: "INV0037120",
  date: "2026-11-26",
  reference: "Kuruman  26/11/2026",
  supplierVatNumber: "4910 313 404",
  customerName: "Autoforce Combined",
  grandTotal: "3532.8",
  lines: [{ description: "KURUMAN DEPOT - DIESEL", quantity: "100", unitPrice: "30.7200", discountPercent: "", vatPercent: "15.00", exclTotal: "3072", inclTotal: "3532.80", ...line }],
  ...over,
});

describe("independent AI cross-check", () => {
  it("agrees when only case, spacing, punctuation or trailing zeros differ", () => {
    expect(compareWithAiRead(stored(), [aiRead()])).toEqual([]);
  });

  it("reports every field that differs, side by side", () => {
    const d = compareWithAiRead(stored(), [aiRead({ customerName: "AUTOFORCE QUADS", date: "2026-11-27" }, { quantity: "1000.00" })]);
    expect(d).toEqual([
      { field: "Date", stored: "2026-11-26", ai: "2026-11-27" },
      { field: "Customer", stored: "AUTOFORCE COMBINED", ai: "AUTOFORCE QUADS" },
      { field: "Line 1 quantity", stored: "100", ai: "1000.00" },
    ]);
  });

  it("reports a missing or extra line", () => {
    const two = aiRead();
    two.lines.push({ ...two.lines[0]! });
    expect(compareWithAiRead(stored(), [two])).toContainEqual({ field: "Number of lines", stored: "1", ai: "2" });
  });

  it("picks the right invoice from a page with several, and flags when the AI cannot find it", () => {
    expect(compareWithAiRead(stored(), [aiRead({ number: "INV0000001" }), aiRead()])).toEqual([]);
    expect(compareWithAiRead(stored(), [aiRead({ number: "A" }), aiRead({ number: "B" })])).toEqual([{ field: "Invoice", stored: "INV0037120", ai: "AI found A, B" }]);
    expect(compareWithAiRead(stored(), [aiRead({ number: "INV0037121" })])).toEqual([{ field: "Invoice number", stored: "INV0037120", ai: "INV0037121" }]);
  });

  it("treats an unreadable AI number as a disagreement, never as a match", () => {
    expect(compareWithAiRead(stored(), [aiRead({ grandTotal: "3532.80?" })])).toContainEqual({ field: "Grand total", stored: "3532.8", ai: "3532.80?" });
  });

  it.skipIf(!HAS_SAMPLE)("finds no false differences on any real sample invoice read exactly", async () => {
    for (const inv of await loadSampleInvoices()) {
      const exact: AiInvoice = {
        number: inv.number,
        date: inv.date,
        reference: inv.reference,
        supplierVatNumber: inv.supplierVatNumber ?? "",
        customerName: inv.customerName,
        grandTotal: inv.grandTotal.toFixed(),
        lines: inv.lines.map((l) => ({ description: l.description, quantity: l.quantity.toFixed(), unitPrice: l.unitPrice.toFixed(), discountPercent: l.discountPercent.toFixed(), vatPercent: l.vatPercent.toFixed(), exclTotal: l.exclTotal.toFixed(), inclTotal: l.inclTotal.toFixed() })),
      };
      expect(compareWithAiRead(inv, [exact]), inv.number).toEqual([]);
    }
  });

  it("a person-confirmed invoice the AI did not agree with stays visible as a warning in the batch", () => {
    const inv = { ...stored(), crossCheckStatus: "DISAGREED" as const };
    const r = reconcile({ period: { from: "2026-11-26", to: "2026-11-26" }, transactions: [], invoices: [inv], reference: SEED_REFERENCE, settings: DEFAULT_SETTINGS });
    const w = r.exceptions.find((e) => e.code === "INVOICE_NOT_CROSS_CHECKED")!;
    expect(w.severity).toBe("WARNING");
    expect(w.message).toContain("disagrees");
    const ok = reconcile({ period: { from: "2026-11-26", to: "2026-11-26" }, transactions: [], invoices: [{ ...inv, crossCheckStatus: "AGREED" }], reference: SEED_REFERENCE, settings: DEFAULT_SETTINGS });
    expect(ok.exceptions.some((e) => e.code === "INVOICE_NOT_CROSS_CHECKED")).toBe(false);
  });
});
