/**
 * TMS diesel order export for subcontractors (the "export.csv" files): one row per order, with the FMS / RPS
 * transaction the TMS linked it to once the vehicle was filled. Subcontractors fill on our FMS / RPS accounts,
 * so every filled order should be a pump transaction in those exports.
 *
 * The header repeats "Fleet Registration", "Litres" and "Depot": the first set is the order, the set after
 * "Transaction ID" is the fill. A row is one of:
 *   - order + fill    (Diesel Order # and Transaction ID)
 *   - open order      (Diesel Order #, no Transaction ID): ordered, not filled (yet)
 *   - fill only       (Transaction ID, no order columns): the order itself is not in this export
 * Pure parsing, no I/O. Never drops a row silently: every data row becomes a record or an issue.
 */
import { DecimalParseError, parseDecimal, parseOptionalDecimal, round, ZERO } from "@/lib/money";
import { parseCsv } from "./csv/parse";
import type { ImportIssue } from "./csv/profiles";
import { parseTs, regKey, type TmsImportResult, type TmsRecord } from "./tms";

/** Columns that identify the order export (all must be present). */
export const ORDER_HEADERS = ["Diesel Order #", "Subcontractor", "Created Time", "Transaction ID", "TMS Order #", "Transaction Time"] as const;

/** "OAFB-AFB23670" -> "AFB23670" (the TMS prefixes order numbers on fills with "OAFB-"). */
export const normaliseOrderNumber = (s: string): string => s.trim().replace(/^OAFB-/i, "");

/** Every order number a fill was dispensed against: its own diesel order and the TMS order number on the fill. */
export function filledOrderNumbers(records: { order: { transactionRef: string | null; number: string; fillOrderNumber: string | null } | null }[]): Set<string> {
  const out = new Set<string>();
  for (const r of records) {
    if (!r.order?.transactionRef) continue;
    if (r.order.number) out.add(r.order.number);
    if (r.order.fillOrderNumber) out.add(r.order.fillOrderNumber);
  }
  return out;
}

const clean = (h: string) => h.trim().replace(/^﻿/, "");

export function isSubcontractorOrderHeader(headers: string[]): boolean {
  const set = new Set(headers.map(clean));
  return ORDER_HEADERS.every((h) => set.has(h));
}

export function looksLikeSubcontractorOrders(text: string): boolean {
  try {
    const firstLine = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "";
    return isSubcontractorOrderHeader(parseCsv(firstLine)[0] ?? []);
  } catch {
    return false;
  }
}

export function importSubcontractorOrdersCsv(text: string, fileName: string): TmsImportResult {
  const issues: ImportIssue[] = [];
  const records: TmsRecord[] = [];
  const fail = (code: string, message: string): TmsImportResult => {
    issues.push({ row: 0, severity: "ERROR", code, message });
    return { records, issues, ok: false, from: null, to: null };
  };
  let rows: string[][];
  try {
    rows = parseCsv(text);
  } catch (e) {
    return fail("CSV_MALFORMED", (e as Error).message);
  }
  if (rows.length === 0) return fail("CSV_EMPTY", "The file is empty");
  const headers = rows[0]!.map(clean);
  if (!isSubcontractorOrderHeader(headers)) return fail("PROFILE_UNKNOWN", `Not a TMS diesel order export: it needs the columns ${ORDER_HEADERS.join(", ")}`);
  const fillStart = headers.indexOf("Transaction ID");
  const orderCol = (name: string) => headers.slice(0, fillStart).indexOf(name);
  const fillCol = (name: string) => {
    const i = headers.slice(fillStart).indexOf(name);
    return i < 0 ? -1 : fillStart + i;
  };
  const col = {
    order: orderCol("Diesel Order #"), sub: orderCol("Subcontractor"), client: orderCol("Client"), orderReg: orderCol("Fleet Registration"),
    orderLitres: orderCol("Litres"), created: orderCol("Created Time"), status: orderCol("Status"), station: orderCol("Depot"),
    tx: fillStart, tmsOrder: fillCol("TMS Order #"), fillReg: fillCol("Fleet Registration"), fillLitres: fillCol("Litres"), odometer: fillCol("Odometer"),
    price: fillCol("Rand/Litre"), cost: fillCol("Rand Total"), txTime: fillCol("Transaction Time"),
  };
  const missing = Object.entries({ "Fleet Registration (order)": col.orderReg, "Litres (order)": col.orderLitres, "Fleet Registration (fill)": col.fillReg, "Litres (fill)": col.fillLitres }).filter(([, i]) => i < 0).map(([k]) => k);
  if (missing.length) return fail("COLUMNS_MISSING", `Missing columns: ${missing.join(", ")}`);

  const seenTx = new Map<string, number>();
  const seenOpen = new Map<string, number>();
  for (let r = 1; r < rows.length; r++) {
    const line = r + 1;
    const cells = rows[r]!;
    if (cells.every((c) => c.trim() === "")) continue;
    if (cells.length !== headers.length) {
      issues.push({ row: line, severity: "ERROR", code: "COLUMN_COUNT", message: `Expected ${headers.length} columns, found ${cells.length}` });
      continue;
    }
    const get = (i: number) => (i < 0 ? "" : (cells[i] ?? "").trim());
    try {
      const orderNo = get(col.order);
      const txRef = get(col.tx);
      if (!orderNo && !txRef) throw new Error(`Neither "Diesel Order #" nor "Transaction ID" is filled in`);
      if (txRef) {
        const prev = seenTx.get(txRef);
        if (prev !== undefined) {
          issues.push({ row: line, severity: "ERROR", code: "DUPLICATE_IN_FILE", message: `Transaction ${txRef} already appears on line ${prev}` });
          continue;
        }
        seenTx.set(txRef, line);
      } else {
        const prev = seenOpen.get(orderNo);
        if (prev !== undefined) {
          issues.push({ row: line, severity: "ERROR", code: "DUPLICATE_IN_FILE", message: `Open order ${orderNo} already appears on line ${prev}` });
          continue;
        }
        seenOpen.set(orderNo, line);
      }
      const registration = (txRef ? get(col.fillReg) || get(col.orderReg) : get(col.orderReg)).toUpperCase();
      const key = regKey(registration);
      if (!key) throw new Error(`"Fleet Registration" is blank`);
      const created = get(col.created) ? parseTs(get(col.created), "Created Time").ts : null;
      const when = txRef ? parseTs(get(col.txTime), "Transaction Time") : created ? { ts: created, hasTime: true } : null;
      if (!when) throw new Error(`"Created Time" is blank`);
      const litres = txRef ? parseDecimal(get(col.fillLitres)) : ZERO;
      if (litres.isNegative()) throw new Error(`Litres is negative (${get(col.fillLitres)})`);
      const orderedLitres = parseOptionalDecimal(get(col.orderLitres));
      if (!txRef && orderedLitres === null) throw new Error(`"Litres" (ordered) is blank`);
      const cost = parseOptionalDecimal(get(col.cost));
      const fillOrder = normaliseOrderNumber(get(col.tmsOrder));
      records.push({
        id: `tmssub:${line}`,
        sourceFile: fileName,
        sourceRow: line,
        fleetNumber: "",
        registration,
        regKey: key,
        controller: "",
        driver: "",
        employeeNumber: "",
        date: when.ts.slice(0, 10),
        dateTime: when.ts,
        hasTime: when.hasTime,
        station: get(col.station),
        litres,
        previousOdometer: null,
        currentOdometer: txRef ? parseOptionalDecimal(get(col.odometer)) : null,
        fuelPrice: txRef ? parseOptionalDecimal(get(col.price)) : null,
        fuelCost: txRef && cost !== null ? round(cost, 2) : null,
        company: get(col.client),
        source: "TMS order",
        capturedAt: created ?? when.ts,
        updatedAt: null,
        kind: "SUBCONTRACTOR",
        order: {
          number: orderNo || fillOrder,
          subcontractor: get(col.sub),
          client: get(col.client),
          status: get(col.status),
          orderedLitres,
          transactionRef: txRef || null,
          fillOrderNumber: txRef ? fillOrder || null : null,
        },
      });
    } catch (e) {
      const msg = e instanceof DecimalParseError ? `Invalid number "${e.input}"` : (e as Error).message;
      issues.push({ row: line, severity: "ERROR", code: "ROW_INVALID", message: msg });
    }
  }
  // An order filled in two parts has two rows, each with its transaction. An open row for an order that a fill in
  // the same file was dispensed against (by either order number) is that fill's order, already counted.
  const filledOrders = filledOrderNumbers(records);
  const superseded = records.filter((x) => !x.order!.transactionRef && filledOrders.has(x.order!.number));
  for (const x of superseded) issues.push({ row: x.sourceRow, severity: "INFO", code: "ORDER_FILLED_IN_FILE", message: `Open order ${x.order!.number} was filled (another line of this file has its fill)` });
  const kept = records.filter((x) => !superseded.includes(x));
  if (records.length === 0 && !issues.some((i) => i.severity === "ERROR")) return fail("CSV_EMPTY", "The export has a header row but no orders");
  const dates = kept.map((x) => x.date).sort();
  return { records: kept, issues, ok: !issues.some((i) => i.severity === "ERROR"), from: dates[0] ?? null, to: dates.at(-1) ?? null };
}

export interface OrderMerge {
  /** Incoming records to store (order details carried over where the export has only the fill) */
  keep: TmsRecord[];
  /** Ids of stored records they replace */
  remove: string[];
  /** Incoming open orders not stored because a fill of that order is already stored */
  skipped: number;
}

/**
 * Merge an order export into the stored order records. The TMS is the master, so the latest export wins per
 * order and per fill:
 *   - a fill replaces the stored record of the same transaction, and the stored open order it was dispensed against;
 *   - an open order replaces the stored open order with the same number, but never a fill of that order
 *     (an older export imported after a newer one cannot undo a fill);
 *   - a fill whose order is not in the export keeps the order details already stored for that transaction.
 * `existing` = stored SUBCONTRACTOR records (any that share a transaction or an order number is enough).
 */
export function mergeOrders(existing: TmsRecord[], incoming: TmsRecord[]): OrderMerge {
  const byRef = new Map(existing.filter((e) => e.order?.transactionRef).map((e) => [e.order!.transactionRef!, e]));
  const filledBefore = filledOrderNumbers(existing);
  const filledHere = filledOrderNumbers(incoming);
  const remove = new Set<string>();
  const keep: TmsRecord[] = [];
  let skipped = 0;
  const openWith = (n: string | null) => existing.filter((e) => e.order && !e.order.transactionRef && n && e.order.number === n);
  for (const src of incoming) {
    const t: TmsRecord = { ...src, order: { ...src.order! } };
    const o = t.order!;
    if (o.transactionRef) {
      const prev = byRef.get(o.transactionRef);
      if (prev) {
        remove.add(prev.id);
        if (!o.subcontractor && prev.order?.subcontractor) {
          o.number = prev.order.number || o.number;
          o.subcontractor = prev.order.subcontractor;
          o.client = prev.order.client;
          o.status = prev.order.status;
          o.orderedLitres ??= prev.order.orderedLitres;
          if (!t.station) t.station = prev.station;
          if (!t.company) t.company = prev.company;
        }
      }
      for (const e of [...openWith(o.number), ...openWith(o.fillOrderNumber)]) remove.add(e.id);
      keep.push(t);
    } else if (filledBefore.has(o.number) || filledHere.has(o.number)) {
      skipped++;
    } else {
      for (const e of openWith(o.number)) remove.add(e.id);
      keep.push(t);
    }
  }
  return { keep, remove: [...remove], skipped };
}
