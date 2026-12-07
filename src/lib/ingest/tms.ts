/**
 * TMS "Diesel Summary" export: the fleet's own record of every fill (driver tablet or office capture).
 * Pure parsing, no I/O. Never drops a row silently: every data row becomes a record or an ERROR issue.
 */
import { DecimalParseError, parseDecimal, parseOptionalDecimal, round, type Decimal } from "@/lib/money";
import type { IsoDate, LocalTimestamp } from "@/lib/domain/types";
import { parseCsv } from "./csv/parse";
import type { ImportIssue } from "./csv/profiles";

export interface TmsRecord {
  /** DB id, or "tms:<row>" before saving */
  id: string;
  sourceFile: string;
  sourceRow: number;
  fleetNumber: string;
  registration: string;
  regKey: string;
  controller: string;
  driver: string;
  employeeNumber: string;
  date: IsoDate;
  dateTime: LocalTimestamp;
  /** False when the TMS gives only a date (time 00:00:00, typical for office capture) */
  hasTime: boolean;
  station: string;
  litres: Decimal;
  previousOdometer: Decimal | null;
  currentOdometer: Decimal | null;
  fuelPrice: Decimal | null;
  fuelCost: Decimal | null;
  company: string;
  source: string;
  capturedAt: LocalTimestamp;
  updatedAt: LocalTimestamp | null;
  /** FLEET = diesel summary fill; SUBCONTRACTOR = diesel order (see subcontractorOrders.ts) */
  kind: TmsKind;
  order: SubcontractorOrder | null;
}

export type TmsKind = "FLEET" | "SUBCONTRACTOR";

export interface SubcontractorOrder {
  /** Diesel order number ("AFB22456"); for a fill whose order is not in the export, the TMS order number */
  number: string;
  /** Blank when the export has only the fill (the order itself is not in the file) */
  subcontractor: string;
  client: string;
  status: string;
  orderedLitres: Decimal | null;
  /** FMS / RPS transaction the TMS linked the fill to; null = order not filled yet */
  transactionRef: string | null;
  /** Order number the fill was dispensed against ("TMS Order #" without "OAFB-"); null when not filled */
  fillOrderNumber: string | null;
}

/** Subcontractor name the TMS uses for Autoforce's own vehicles ordering through the order system. */
export const OWN_FLEET_SUBCONTRACTOR = "AUTOFORCE";
/** True when the order is for a real subcontractor (not blank, not Autoforce itself). */
export const isSubcontractor = (o: SubcontractorOrder | null): boolean => {
  const name = (o?.subcontractor ?? "").trim().toUpperCase();
  return name !== "" && name !== OWN_FLEET_SUBCONTRACTOR;
};

/**
 * Does this record make its vehicle one the TMS tracks (so a pump fill with no TMS record is a gap)? Every
 * diesel-summary fill does; an order only for a real subcontractor (they must order to fill on our accounts).
 * Autoforce's own vehicles use the order system only now and then, so their orders do not.
 */
export const tracksVehicle = (t: { kind: TmsKind; order: Pick<SubcontractorOrder, "subcontractor"> | null }): boolean =>
  t.kind === "FLEET" || isSubcontractor(t.order as SubcontractorOrder | null);

/** Columns that identify a TMS export (all must be present). */
export const TMS_HEADERS = ["Fleet #", "Fleet Registration", "Date", "Station", "Litres", "Captured Date/Time"] as const;

/** Vehicle matching key: "dgy 675-nc" -> "DGY675NC". Used for TMS and FMS/RPS alike. */
export const regKey = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function isTmsHeader(headers: string[]): boolean {
  const set = new Set(headers.map((h) => h.trim().replace(/^﻿/, "")));
  return TMS_HEADERS.every((h) => set.has(h));
}

/** First line of a CSV text, split into headers (enough to tell a TMS export from FMS/RPS). */
export function looksLikeTms(text: string): boolean {
  try {
    const firstLine = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "";
    return isTmsHeader(parseCsv(firstLine)[0] ?? []);
  } catch {
    return false;
  }
}

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

function validDate(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseTs(raw: string, column: string): { ts: LocalTimestamp; hasTime: boolean } {
  const s = raw.trim();
  const m = TS_RE.exec(s);
  if (!m) throw new Error(`"${column}" is not a date-time: "${raw}"`);
  const [, y, mo, d, h = "00", mi = "00", sec = "00"] = m;
  if (!validDate(+y!, +mo!, +d!) || +h > 23 || +mi > 59 || +sec > 59) throw new Error(`"${column}" is not a valid date-time: "${raw}"`);
  return { ts: `${y}-${mo}-${d}T${h}:${mi}:${sec}`, hasTime: !(h === "00" && mi === "00" && sec === "00") };
}

export interface TmsImportResult {
  records: TmsRecord[];
  issues: ImportIssue[];
  ok: boolean;
  /** Earliest and latest fill date in the file (null when there are no rows). */
  from: IsoDate | null;
  to: IsoDate | null;
}

export function importTmsCsv(text: string, fileName: string): TmsImportResult {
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
  const headers = rows[0]!.map((h) => h.trim());
  if (!isTmsHeader(headers)) return fail("PROFILE_UNKNOWN", `Not a TMS diesel summary export: it needs the columns ${TMS_HEADERS.join(", ")}`);
  if (rows.length === 1) return fail("CSV_EMPTY", "The export has a header row but no fills");
  const index = new Map(headers.map((h, i) => [h, i]));

  for (let r = 1; r < rows.length; r++) {
    const line = r + 1;
    const cells = rows[r]!;
    if (cells.every((c) => c.trim() === "")) continue;
    if (cells.length !== headers.length) {
      issues.push({ row: line, severity: "ERROR", code: "COLUMN_COUNT", message: `Expected ${headers.length} columns, found ${cells.length}` });
      continue;
    }
    const get = (col: string): string => {
      const i = index.get(col);
      return i === undefined ? "" : (cells[i] ?? "").trim();
    };
    try {
      const registration = get("Fleet Registration").toUpperCase();
      const key = regKey(registration);
      if (!key) throw new Error(`"Fleet Registration" is blank`);
      const { ts: dateTime, hasTime } = parseTs(get("Date"), "Date");
      const litres = parseDecimal(get("Litres"));
      if (litres.isNegative()) throw new Error(`Litres is negative (${get("Litres")})`);
      const captured = parseTs(get("Captured Date/Time"), "Captured Date/Time").ts;
      const updatedRaw = get("Updated Date/Time");
      const cost = parseOptionalDecimal(get("Fuel Cost"));
      records.push({
        id: `tms:${line}`,
        sourceFile: fileName,
        sourceRow: line,
        fleetNumber: get("Fleet #"),
        registration,
        regKey: key,
        controller: get("Controller"),
        driver: get("Driver"),
        employeeNumber: get("Employee Number"),
        date: dateTime.slice(0, 10),
        dateTime,
        hasTime,
        station: get("Station"),
        litres,
        previousOdometer: parseOptionalDecimal(get("Previous Odometer")),
        currentOdometer: parseOptionalDecimal(get("Current Odometer")),
        fuelPrice: parseOptionalDecimal(get("Fuel Price")),
        // The TMS prints floating-point artefacts ("7500.299999999999"): cents are what it means.
        fuelCost: cost === null ? null : round(cost, 2),
        company: get("Company"),
        source: get("Source"),
        capturedAt: captured,
        updatedAt: updatedRaw ? parseTs(updatedRaw, "Updated Date/Time").ts : null,
        kind: "FLEET",
        order: null,
      });
    } catch (e) {
      const msg = e instanceof DecimalParseError ? `Invalid number "${e.input}"` : (e as Error).message;
      issues.push({ row: line, severity: "ERROR", code: "ROW_INVALID", message: msg });
    }
  }
  if (records.some((x) => x.litres.isZero())) {
    issues.push({ row: 0, severity: "WARNING", code: "ZERO_LITRES", message: `${records.filter((x) => x.litres.isZero()).length} fill(s) have 0 litres` });
  }
  const dates = records.map((x) => x.date).sort();
  return { records, issues, ok: !issues.some((i) => i.severity === "ERROR"), from: dates[0] ?? null, to: dates.at(-1) ?? null };
}
