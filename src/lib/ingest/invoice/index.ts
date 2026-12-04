/**
 * Turn an uploaded (possibly merged) invoice PDF into Invoice records.
 * One invoice may span several pages ("PAGE: 1/2"); one PDF usually holds
 * many invoices, one per page.
 */
import type { Invoice } from "@/lib/domain/types";
import { extractPdfText, type PageText } from "./pdfText";
import { parseInvoicePage, STANDARD_TAX_INVOICE, type InvoiceTemplate, type ParsedPage } from "./template";
import { checkInvoiceArithmetic, type InvoiceCheckIssue } from "./checks";

export type PageOutcome =
  | { pageNumber: number; status: "PARSED"; invoiceNumber: string }
  | { pageNumber: number; status: "NO_TEXT" | "FAILED"; errors: string[] };

export interface ParsedPdf {
  invoices: Invoice[];
  /** Arithmetic issues per invoice id (empty array = passed). */
  checks: Record<string, InvoiceCheckIssue[]>;
  pages: PageOutcome[];
}

export async function parseInvoicePdf(
  data: Uint8Array,
  sourceFile: string,
  templates: InvoiceTemplate[] = [STANDARD_TAX_INVOICE],
): Promise<ParsedPdf> {
  const pages = await extractPdfText(data);
  return parseInvoicePages(pages, sourceFile, templates);
}

export function parseInvoicePages(pages: PageText[], sourceFile: string, templates: InvoiceTemplate[]): ParsedPdf {
  const outcomes: PageOutcome[] = [];
  const parsed: ParsedPage[] = [];

  for (const page of pages) {
    if (!page.hasText) {
      outcomes.push({ pageNumber: page.pageNumber, status: "NO_TEXT", errors: ["Page has no text layer (scanned image)"] });
      continue;
    }
    let lastErrors: string[] = [];
    let done = false;
    for (const t of templates) {
      const r = parseInvoicePage(page, t);
      if (r.ok) {
        parsed.push(r.page);
        outcomes.push({ pageNumber: page.pageNumber, status: "PARSED", invoiceNumber: r.page.number });
        done = true;
        break;
      }
      lastErrors = r.errors;
    }
    if (!done) outcomes.push({ pageNumber: page.pageNumber, status: "FAILED", errors: lastErrors });
  }

  // Assemble multi-page invoices: consecutive pages with the same number.
  const invoices: Invoice[] = [];
  const checks: Record<string, InvoiceCheckIssue[]> = {};
  let group: ParsedPage[] = [];
  const flush = () => {
    if (group.length === 0) return;
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const expected = first.pageOf.of;
    const pageNos = group.map((p) => p.pageOf.page);
    const complete = expected === group.length && pageNos.every((n, i) => n === i + 1) && last.totals !== null;
    if (!complete) {
      for (const p of group) {
        const idx = outcomes.findIndex((o) => o.pageNumber === p.pageNumber);
        outcomes[idx] = {
          pageNumber: p.pageNumber,
          status: "FAILED",
          errors: [`Invoice ${first.number}: pages ${pageNos.join(",")} of ${expected} found; invoice incomplete`],
        };
      }
      group = [];
      return;
    }
    const id = `${sourceFile}#p${first.pageNumber}`;
    const totals = last.totals!;
    const invoice: Invoice = {
      id,
      number: first.number,
      documentTitle: first.title,
      isCopy: first.isCopy,
      date: first.date,
      dueDate: first.dueDate,
      reference: first.reference,
      supplierName: first.supplierName,
      supplierVatNumber: first.supplierVatNumber,
      customerName: first.customerName,
      customerVatNumber: first.customerVatNumber,
      totalDiscount: totals.discount,
      totalExclusive: totals.exclusive,
      totalVat: totals.vat,
      grandTotal: totals.grandTotal,
      amountDecimals: totals.amountDecimals,
      lines: group
        .flatMap((p) => p.lines)
        .map((l, i) => ({
          id: `${id}:${i + 1}`,
          lineNo: i + 1,
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discountPercent: l.discountPercent,
          vatPercent: l.vatPercent,
          exclTotal: l.exclTotal,
          inclTotal: l.inclTotal,
        })),
      sourceFile,
      sourcePages: group.map((p) => p.pageNumber),
      extractionMethod: "TEXT",
    };
    invoices.push(invoice);
    checks[id] = checkInvoiceArithmetic(invoice);
    group = [];
  };

  for (const p of parsed) {
    const prev = group[group.length - 1];
    if (prev && (prev.number !== p.number || p.pageOf.page === 1)) flush();
    group.push(p);
  }
  flush();

  return { invoices, checks, pages: outcomes };
}
