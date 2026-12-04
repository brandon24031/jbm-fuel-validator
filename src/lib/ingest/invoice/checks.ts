/**
 * Arithmetic self-consistency checks for an invoice. Used on every invoice,
 * whatever the extraction method: a TEXT invoice that passes may be
 * auto-confirmed; an AI-extracted one that fails is a strong sign of a
 * misread digit.
 */
import { Decimal, round, sum, type RoundingMode } from "@/lib/money";
import type { Invoice } from "@/lib/domain/types";

export interface InvoiceCheckIssue {
  code: "LINE_EXCL" | "LINE_INCL" | "TOTAL_EXCL" | "TOTAL_VAT" | "GRAND_TOTAL" | "NO_LINES" | "NON_POSITIVE";
  message: string;
  lineNo?: number;
}

const HUNDRED = new Decimal(100);
const ONE = new Decimal(1);

export function checkInvoiceArithmetic(inv: Invoice, rounding: RoundingMode = "HALF_UP"): InvoiceCheckIssue[] {
  const issues: InvoiceCheckIssue[] = [];
  const dp = inv.amountDecimals;
  if (inv.lines.length === 0) issues.push({ code: "NO_LINES", message: "Invoice has no lines" });

  for (const l of inv.lines) {
    if (!l.quantity.isPositive() || !l.unitPrice.isPositive()) {
      issues.push({ code: "NON_POSITIVE", lineNo: l.lineNo, message: `Line ${l.lineNo}: quantity and price must be positive` });
    }
    const gross = l.quantity.times(l.unitPrice);
    const excl = round(gross.times(ONE.minus(l.discountPercent.div(HUNDRED))), dp, rounding);
    if (!excl.eq(l.exclTotal)) {
      issues.push({
        code: "LINE_EXCL",
        lineNo: l.lineNo,
        message: `Line ${l.lineNo}: ${l.quantity.toFixed()} x ${l.unitPrice.toFixed()} less ${l.discountPercent.toFixed()}% = ${excl.toFixed(dp)}, invoice shows ${l.exclTotal.toFixed(dp)}`,
      });
    }
    const incl = round(l.exclTotal.times(ONE.plus(l.vatPercent.div(HUNDRED))), dp, rounding);
    if (!incl.eq(l.inclTotal)) {
      issues.push({
        code: "LINE_INCL",
        lineNo: l.lineNo,
        message: `Line ${l.lineNo}: excl ${l.exclTotal.toFixed(dp)} + ${l.vatPercent.toFixed()}% VAT = ${incl.toFixed(dp)}, invoice shows ${l.inclTotal.toFixed(dp)}`,
      });
    }
  }

  const sumExcl = sum(inv.lines.map((l) => l.exclTotal));
  if (!sumExcl.eq(inv.totalExclusive)) {
    issues.push({ code: "TOTAL_EXCL", message: `Sum of line totals ${sumExcl.toFixed(dp)} != Total Exclusive ${inv.totalExclusive.toFixed(dp)}` });
  }
  const sumVat = sum(inv.lines.map((l) => l.inclTotal.minus(l.exclTotal)));
  if (!sumVat.eq(inv.totalVat)) {
    issues.push({ code: "TOTAL_VAT", message: `Sum of line VAT ${sumVat.toFixed(dp)} != Total VAT ${inv.totalVat.toFixed(dp)}` });
  }
  const grand = inv.totalExclusive.plus(inv.totalVat);
  if (!grand.eq(inv.grandTotal)) {
    issues.push({ code: "GRAND_TOTAL", message: `Total Exclusive + VAT ${grand.toFixed(dp)} != Grand Total ${inv.grandTotal.toFixed(dp)}` });
  }
  return issues;
}
