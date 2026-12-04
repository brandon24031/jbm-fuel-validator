/**
 * Layout-driven invoice template. Reads labelled header fields, the FROM/TO
 * party block, the line table (columns located by their header positions)
 * and the totals block. The template is data, so new supplier layouts can be
 * added in Settings without code changes.
 *
 * The parser is deliberately strict: any table text that cannot be placed in
 * a column, or any missing field, fails the page so a human (or the OCR path)
 * reviews it. It never guesses.
 */
import { decimalPlacesOf, DecimalParseError, parseDecimal, type Decimal } from "@/lib/money";
import type { IsoDate } from "@/lib/domain/types";
import type { PageText, TextItem } from "./pdfText";

export interface InvoiceTemplate {
  code: string;
  name: string;
  titles: string[];
  /** Titles that mark a reprinted copy of an invoice (duplicate risk). */
  copyTitles: string[];
  header: { number: string; reference: string; date: string; dueDate: string; page: string; stopLabels: string[] };
  parties: { from: string; to: string; supplierVat: string; customerVat: string };
  columns: {
    description: string;
    quantity: string;
    unitPrice: string;
    discount: string;
    vat: string;
    exclTotal: string;
    inclTotal: string;
  };
  totals: { discount: string; exclusive: string; vat: string; subTotal: string; grandTotal: string };
  /** Max distance (pt) between a value's right edge and its column header's right edge. */
  columnTolerance: number;
  /** Max vertical distance (pt) a wrapped line may sit below its line anchor. */
  wrapDistance: number;
}

export const STANDARD_TAX_INVOICE: InvoiceTemplate = {
  code: "STANDARD_TAX_INVOICE",
  name: "Standard TAX INVOICE (JBM Fuels / Middelburg Truckstop)",
  titles: ["TAX INVOICE", "COPY TAX INVOICE"],
  copyTitles: ["COPY TAX INVOICE"],
  header: {
    number: "NUMBER:",
    reference: "REFERENCE:",
    date: "DATE:",
    dueDate: "DUE DATE:",
    page: "PAGE:",
    stopLabels: ["SALES REP:", "OVERALL DISCOUNT %:"],
  },
  parties: { from: "FROM", to: "TO", supplierVat: "VAT NO:", customerVat: "CUSTOMER VAT NO:" },
  columns: {
    description: "Description",
    quantity: "Quantity",
    unitPrice: "Excl. Price",
    discount: "Disc %",
    vat: "VAT %",
    exclTotal: "Excl. Total",
    inclTotal: "Incl. Total",
  },
  totals: {
    discount: "Total Discount:",
    exclusive: "Total Exclusive:",
    vat: "Total VAT:",
    subTotal: "Sub Total:",
    grandTotal: "Grand Total:",
  },
  columnTolerance: 8,
  wrapDistance: 22,
};

export interface ParsedLine {
  description: string;
  quantity: Decimal;
  unitPrice: Decimal;
  discountPercent: Decimal;
  vatPercent: Decimal;
  exclTotal: Decimal;
  inclTotal: Decimal;
  /** Raw strings as printed, kept for the audit trail. */
  raw: Record<string, string>;
}

export interface ParsedPage {
  pageNumber: number;
  title: string;
  isCopy: boolean;
  number: string;
  reference: string;
  date: IsoDate;
  dueDate: IsoDate | null;
  pageOf: { page: number; of: number };
  supplierName: string;
  supplierVatNumber: string | null;
  customerName: string;
  customerVatNumber: string | null;
  lines: ParsedLine[];
  /** Present on the last page of an invoice. */
  totals: {
    discount: Decimal;
    exclusive: Decimal;
    vat: Decimal;
    subTotal: Decimal;
    grandTotal: Decimal;
    amountDecimals: number;
  } | null;
}

export type PageParseResult = { ok: true; page: ParsedPage } | { ok: false; pageNumber: number; errors: string[] };

const ROW_TOL = 2.5;

const right = (i: TextItem) => i.x + i.w;
const sameRow = (a: TextItem, b: TextItem) => Math.abs(a.y - b.y) <= ROW_TOL;
const byReading = (a: TextItem, b: TextItem) => (Math.abs(a.y - b.y) > ROW_TOL ? b.y - a.y : a.x - b.x);

function findLabel(items: TextItem[], label: string): TextItem | undefined {
  return items.filter((i) => i.str === label).sort((a, b) => b.y - a.y)[0];
}

/** Parse "26/11/2026" (day first) into an ISO date, validating the calendar. */
export function parseDmyDate(raw: string): IsoDate | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw.trim());
  if (!m) return null;
  const d = +m[1]!;
  const mo = +m[2]!;
  const y = +m[3]!;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function parseInvoicePage(page: PageText, t: InvoiceTemplate = STANDARD_TAX_INVOICE): PageParseResult {
  const errors: string[] = [];
  const items = page.items;
  const fail = (): PageParseResult => ({ ok: false, pageNumber: page.pageNumber, errors });

  if (!page.hasText) {
    errors.push("Page has no text layer (scanned image)");
    return fail();
  }
  const title = t.titles.find((title) => items.some((i) => i.str === title));
  if (!title) {
    errors.push(`Document title not found (expected one of: ${t.titles.join(", ")})`);
    return fail();
  }

  /* ---------------- header block (left column, above FROM) ---------------- */
  const fromLabel = findLabel(items, t.parties.from);
  const toLabel = findLabel(items, t.parties.to);
  if (!fromLabel || !toLabel) {
    errors.push("FROM/TO party block not found");
    return fail();
  }

  const headerLabelNames = [t.header.number, t.header.reference, t.header.date, t.header.dueDate, t.header.page, ...t.header.stopLabels];
  const headerLabels = headerLabelNames
    .map((name) => ({ name, item: findLabel(items, name) }))
    .filter((l): l is { name: string; item: TextItem } => !!l.item && l.item.y > fromLabel.y)
    .sort((a, b) => b.item.y - a.item.y);
  const headerLabelSet = new Set(headerLabels.map((l) => l.item));

  const headerValue = (name: string): string | null => {
    const idx = headerLabels.findIndex((l) => l.name === name);
    if (idx === -1) return null;
    const label = headerLabels[idx]!.item;
    const nextY = headerLabels[idx + 1]?.item.y ?? fromLabel.y;
    const parts = items
      .filter(
        (i) =>
          !headerLabelSet.has(i) &&
          i.x > label.x + 1 &&
          i.x < toLabel.x &&
          i.y <= label.y + ROW_TOL &&
          i.y > nextY + ROW_TOL,
      )
      .sort(byReading);
    return parts.map((p) => p.str).join(" ").trim() || null;
  };

  const number = headerValue(t.header.number);
  const reference = headerValue(t.header.reference) ?? "";
  const dateRaw = headerValue(t.header.date);
  const dueRaw = headerValue(t.header.dueDate);
  const pageRaw = headerValue(t.header.page);

  if (!number) errors.push("Invoice NUMBER not found");
  const date = dateRaw ? parseDmyDate(dateRaw) : null;
  if (!date) errors.push(`Invoice DATE missing or invalid ("${dateRaw ?? ""}")`);
  const dueDate = dueRaw ? parseDmyDate(dueRaw) : null;
  let pageOf = { page: 1, of: 1 };
  if (pageRaw) {
    const m = /^(\d+)\s*\/\s*(\d+)$/.exec(pageRaw);
    if (m) pageOf = { page: +m[1]!, of: +m[2]! };
    else errors.push(`PAGE value not understood ("${pageRaw}")`);
  }

  /* ---------------- parties ---------------- */
  const belowFrom = items.filter((i) => i.y < fromLabel.y - ROW_TOL).sort((a, b) => b.y - a.y);
  const nameRowY = belowFrom[0]?.y;
  const nameRow = nameRowY === undefined ? [] : items.filter((i) => Math.abs(i.y - nameRowY) <= ROW_TOL).sort((a, b) => a.x - b.x);
  const supplierName = nameRow.filter((i) => i.x < toLabel.x - 5).map((i) => i.str).join(" ").trim();
  const customerName = nameRow.filter((i) => i.x >= toLabel.x - 5).map((i) => i.str).join(" ").trim();
  if (!supplierName) errors.push("Supplier name (FROM) not found");
  if (!customerName) errors.push("Customer name (TO) not found");

  const valueRightOf = (label: TextItem | undefined, maxX: number): string | null => {
    if (!label) return null;
    const v = items
      .filter((i) => i !== label && sameRow(i, label) && i.x >= right(label) - 1 && i.x < maxX)
      .sort((a, b) => a.x - b.x)
      .map((i) => i.str)
      .join(" ")
      .trim();
    return v || null;
  };
  const supplierVatLabel = items.find((i) => i.str === t.parties.supplierVat && i.x < toLabel.x);
  const customerVatLabel = items.find((i) => i.str === t.parties.customerVat);
  const supplierVatNumber = valueRightOf(supplierVatLabel, toLabel.x - 5);
  const customerVatNumber = valueRightOf(customerVatLabel, Number.POSITIVE_INFINITY);

  /* ---------------- line table ---------------- */
  const colDefs = t.columns;
  const qtyHeader = findLabel(items, colDefs.quantity);
  if (!qtyHeader) {
    errors.push("Line table header not found");
    return fail();
  }
  const headerRow = items.filter((i) => sameRow(i, qtyHeader));
  const headerFor = (label: string) => headerRow.find((i) => i.str === label);
  const descHeader = headerFor(colDefs.description);
  const numericCols = (
    [
      ["quantity", colDefs.quantity],
      ["unitPrice", colDefs.unitPrice],
      ["discount", colDefs.discount],
      ["vat", colDefs.vat],
      ["exclTotal", colDefs.exclTotal],
      ["inclTotal", colDefs.inclTotal],
    ] as const
  ).map(([key, label]) => ({ key, label, header: headerFor(label) }));
  const missingCols = numericCols.filter((c) => !c.header).map((c) => c.label);
  if (!descHeader) missingCols.unshift(colDefs.description);
  if (missingCols.length) {
    errors.push(`Line table columns not found: ${missingCols.join(", ")}`);
    return fail();
  }

  const totalLabels = Object.values(t.totals)
    .map((l) => findLabel(items, l))
    .filter((i): i is TextItem => !!i);
  const totalsTopY = totalLabels.length ? Math.max(...totalLabels.map((i) => i.y)) : Number.NEGATIVE_INFINITY;

  const columnOf = (i: TextItem): string | null => {
    if (Math.abs(i.x - descHeader!.x) <= t.columnTolerance) return "description";
    let best: { key: string; d: number } | null = null;
    for (const c of numericCols) {
      const d = Math.abs(right(i) - right(c.header!));
      if (d <= t.columnTolerance && (!best || d < best.d)) best = { key: c.key, d };
    }
    return best?.key ?? null;
  };

  const unitPriceHeader = numericCols.find((c) => c.key === "unitPrice")!.header!;
  const tableItems = items.filter((i) => i.y < qtyHeader.y - ROW_TOL && i.y > totalsTopY + ROW_TOL);
  // Each line item is anchored by its unit price (always a single, unwrapped token).
  const anchors = tableItems
    .filter((i) => columnOf(i) === "unitPrice" && Math.abs(right(i) - right(unitPriceHeader)) <= t.columnTolerance)
    .sort((a, b) => b.y - a.y);
  if (anchors.length === 0) errors.push("No invoice lines found");

  const lines: ParsedLine[] = [];
  const consumed = new Set<TextItem>();
  anchors.forEach((anchor, idx) => {
    const nextAnchorY = anchors[idx + 1]?.y ?? Number.NEGATIVE_INFINITY;
    const lineItems = tableItems.filter(
      (i) => i.y <= anchor.y + ROW_TOL && i.y > nextAnchorY + ROW_TOL && i.y >= anchor.y - t.wrapDistance,
    );
    const cols: Record<string, TextItem[]> = {};
    for (const i of lineItems) {
      const col = columnOf(i);
      if (!col) {
        errors.push(`Line ${idx + 1}: text "${i.str}" does not align with any column`);
        continue;
      }
      (cols[col] ??= []).push(i);
      consumed.add(i);
    }
    const text = (key: string, joiner: string) => (cols[key] ?? []).sort(byReading).map((i) => i.str).join(joiner).trim();
    const raw: Record<string, string> = {
      description: text("description", " "),
      quantity: text("quantity", ""),
      unitPrice: text("unitPrice", ""),
      discount: text("discount", ""),
      vat: text("vat", ""),
      exclTotal: text("exclTotal", ""),
      inclTotal: text("inclTotal", ""),
    };
    try {
      const num = (key: string) => {
        const v = raw[key]!;
        if (!v) throw new Error(`Line ${idx + 1}: ${key} is blank`);
        return parseDecimal(v.replace(/%$/, ""));
      };
      lines.push({
        description: raw.description!,
        quantity: num("quantity"),
        unitPrice: num("unitPrice"),
        discountPercent: num("discount"),
        vatPercent: num("vat"),
        exclTotal: num("exclTotal"),
        inclTotal: num("inclTotal"),
        raw,
      });
    } catch (e) {
      errors.push(e instanceof DecimalParseError ? `Line ${idx + 1}: invalid number "${e.input}"` : (e as Error).message);
    }
  });
  // Any table text not belonging to a line is suspicious: fail rather than ignore it.
  for (const i of tableItems) {
    if (!consumed.has(i) && i.y >= (anchors[anchors.length - 1]?.y ?? 0) - t.wrapDistance) {
      if (!errors.some((e) => e.includes(`"${i.str}"`))) errors.push(`Unexpected text in line table: "${i.str}"`);
    }
  }

  /* ---------------- totals ---------------- */
  let totals: ParsedPage["totals"] = null;
  const totalValue = (label: string): { d: Decimal; raw: string } | null => {
    const l = findLabel(items, label);
    if (!l) return null;
    const v = items.filter((i) => i !== l && sameRow(i, l) && i.x > right(l)).sort((a, b) => b.x - a.x)[0];
    if (!v) return null;
    return { d: parseDecimal(v.str), raw: v.str };
  };
  try {
    const grand = totalValue(t.totals.grandTotal);
    if (grand) {
      const need = (label: string) => {
        const v = totalValue(label);
        if (!v) throw new Error(`Total "${label}" not found`);
        return v.d;
      };
      totals = {
        discount: need(t.totals.discount),
        exclusive: need(t.totals.exclusive),
        vat: need(t.totals.vat),
        subTotal: need(t.totals.subTotal),
        grandTotal: grand.d,
        amountDecimals: decimalPlacesOf(grand.raw),
      };
    } else if (pageOf.page === pageOf.of) {
      errors.push("Grand Total not found on the last page");
    }
  } catch (e) {
    errors.push(e instanceof DecimalParseError ? `Invalid total "${e.input}"` : (e as Error).message);
  }

  if (errors.length) return fail();
  return {
    ok: true,
    page: {
      pageNumber: page.pageNumber,
      title,
      isCopy: t.copyTitles.includes(title),
      number: number!,
      reference,
      date: date!,
      dueDate,
      pageOf,
      supplierName,
      supplierVatNumber,
      customerName,
      customerVatNumber,
      lines,
      totals,
    },
  };
}
