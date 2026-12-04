/**
 * Compare a stored invoice with an independent AI read of the same PDF.
 *
 * The rule is "AI can add doubt, never remove it": any field the two reads do
 * not agree on is reported, and the invoice is held for a person. Nothing the
 * AI read is ever written into the invoice.
 */
import { Decimal } from "@/lib/money";
import type { Invoice } from "@/lib/domain/types";

/** The fields of one AI-read invoice that are compared (numbers as printed strings). */
export interface AiInvoice {
  number: string;
  date: string;
  reference: string;
  supplierVatNumber: string;
  customerName: string;
  grandTotal: string;
  lines: { description: string; quantity: string; unitPrice: string; discountPercent: string; vatPercent: string; exclTotal: string; inclTotal: string }[];
}

export interface CrossCheckDifference {
  field: string;
  stored: string;
  ai: string;
}

/** Case, spacing and punctuation never decide anything downstream, so they are ignored. */
const text = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

function sameNumber(stored: Decimal, ai: string): boolean {
  try {
    return stored.eq(new Decimal(ai === "" ? "0" : ai));
  } catch {
    return false;
  }
}

/** Pick the AI invoice that is the same document as the stored one. */
export function pickAiInvoice(stored: Pick<Invoice, "number">, found: AiInvoice[]): AiInvoice | null {
  const byNumber = found.filter((f) => text(f.number) === text(stored.number));
  if (byNumber.length === 1) return byNumber[0]!;
  if (byNumber.length === 0 && found.length === 1) return found[0]!; // compared, so the number difference is reported
  return null;
}

export function compareWithAiRead(stored: Invoice, found: AiInvoice[]): CrossCheckDifference[] {
  const ai = pickAiInvoice(stored, found);
  if (!ai) {
    return [{ field: "Invoice", stored: stored.number, ai: found.length ? `AI found ${found.map((f) => f.number || "(no number)").join(", ")}` : "AI found no invoice" }];
  }
  const diffs: CrossCheckDifference[] = [];
  const cmpText = (field: string, a: string | null, b: string, norm: (s: string | null) => string = text) => {
    if (norm(a) !== norm(b)) diffs.push({ field, stored: a ?? "", ai: b });
  };
  const cmpNum = (field: string, a: Decimal, b: string) => {
    if (!sameNumber(a, b)) diffs.push({ field, stored: a.toFixed(), ai: b });
  };

  cmpText("Invoice number", stored.number, ai.number);
  cmpText("Date", stored.date, ai.date, (s) => s ?? "");
  cmpText("Reference", stored.reference, ai.reference);
  cmpText("Customer", stored.customerName, ai.customerName);
  cmpText("Supplier VAT number", stored.supplierVatNumber, ai.supplierVatNumber, digits);
  cmpNum("Grand total", stored.grandTotal, ai.grandTotal);

  if (stored.lines.length !== ai.lines.length) {
    diffs.push({ field: "Number of lines", stored: String(stored.lines.length), ai: String(ai.lines.length) });
  }
  const n = Math.min(stored.lines.length, ai.lines.length);
  for (let i = 0; i < n; i++) {
    const s = stored.lines[i]!;
    const a = ai.lines[i]!;
    const p = `Line ${i + 1}`;
    cmpText(`${p} description`, s.description, a.description);
    cmpNum(`${p} quantity`, s.quantity, a.quantity);
    cmpNum(`${p} unit price`, s.unitPrice, a.unitPrice);
    cmpNum(`${p} discount %`, s.discountPercent, a.discountPercent);
    cmpNum(`${p} VAT %`, s.vatPercent, a.vatPercent);
    cmpNum(`${p} excl. total`, s.exclTotal, a.exclTotal);
    cmpNum(`${p} incl. total`, s.inclTotal, a.inclTotal);
  }
  return diffs;
}
