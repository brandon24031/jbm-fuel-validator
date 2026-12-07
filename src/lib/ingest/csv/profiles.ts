/**
 * Export profiles describe how a fuel-management-system CSV maps onto a
 * FuelTransaction. They are plain data so they can be stored in the database
 * and edited in Settings; FMS and RPS below are the seeds derived from the
 * sample exports.
 */
import { DecimalParseError, parseDecimal, parseOptionalDecimal, ZERO } from "@/lib/money";
import type { FuelTransaction, IsoDate, LocalTimestamp } from "@/lib/domain/types";
import { parseCsv } from "./parse";

export type TimestampSource =
  | { kind: "datetime"; column: string } // "2026-12-01 13:02:33"
  | { kind: "dateAndTime"; dateColumn: string; timeColumn: string }; // "2026-11-26" + "00-41 am"

export interface ExportProfile {
  code: string;
  name: string;
  /** Every header listed here must be present for the profile to be detected. */
  headerSignature: string[];
  columns: {
    externalId: string;
    depot: string;
    registration: string;
    vehicle: string;
    unitPrice: string;
    amount: string;
    /** Either a single litres column ... */
    litres?: string;
    /** ... or credit (dispensed) minus debit (reversed). */
    creditLitres?: string;
    debitLitres?: string;
    type?: string;
  };
  /** Timestamp that decides the invoicing day. */
  timestamp: TimestampSource;
  /** Alternative timestamp, used only by diagnostics. */
  altTimestamp?: TimestampSource;
  /** Hours added to source timestamps before taking the date (timezone correction). */
  timestampOffsetHours: number;
  /** Transactions before this hour belong to the previous business day (0 = midnight). */
  businessDayCutoffHour: number;
  /** If the export has a type column, only these types are fuel sales. */
  includeTypes?: string[];
  /**
   * Rows that are not fuel sales at all (e.g. account payments in the FMS export, which also have fewer
   * columns). Recognised by an exact value (trimmed, case-insensitive) in a column; listed as skipped.
   */
  skipRows?: { column: string; equals: string[]; reason: string }[];
  fleetGroup: {
    column?: string;
    /** Upper-cased source value -> fleet group code */
    valueMap: Record<string, string>;
    /** Upper-cased filename token -> fleet group code */
    filenameTokens: Record<string, string>;
  };
}

const FILENAME_FLEET_TOKENS = { COMB: "COMBINED", COMBINED: "COMBINED", QUADS: "QUADS", SUBS: "SUBCONTRACTORS" };

export const FMS_PROFILE: ExportProfile = {
  code: "FMS",
  name: "JBM FMS export",
  headerSignature: ["Date", "Time", "Depot", "Trans Id", "Reg No", "Litres Dispensed", "Price", "Total"],
  columns: {
    externalId: "Trans Id",
    depot: "Depot",
    registration: "Reg No",
    vehicle: "Vehicle",
    unitPrice: "Price",
    amount: "Total",
    litres: "Litres Dispensed",
  },
  timestamp: { kind: "dateAndTime", dateColumn: "Date", timeColumn: "Time" },
  timestampOffsetHours: 0,
  businessDayCutoffHour: 0,
  // The FMS export lists top-ups of the fuel account between the fills: "Payment" in the Depot column, no vehicle or litres.
  skipRows: [{ column: "Depot", equals: ["Payment"], reason: "Account payment (funds top-up), not a fuel sale" }],
  fleetGroup: { valueMap: {}, filenameTokens: FILENAME_FLEET_TOKENS },
};

export const RPS_PROFILE: ExportProfile = {
  code: "RPS",
  name: "RPS export",
  headerSignature: ["Transaction #", "Created At", "Dispensed At", "Depot", "Registration", "Credit (L)", "Unit Price (R/L)", "Amount (R)"],
  columns: {
    externalId: "Transaction #",
    depot: "Depot",
    registration: "Registration",
    vehicle: "Unit",
    unitPrice: "Unit Price (R/L)",
    amount: "Amount (R)",
    creditLitres: "Credit (L)",
    debitLitres: "Debit (L)",
    type: "Type",
  },
  // Proven against the 26/11/2026 invoices: suppliers bill on the dispensed date.
  timestamp: { kind: "datetime", column: "Dispensed At" },
  altTimestamp: { kind: "datetime", column: "Created At" },
  timestampOffsetHours: 0,
  businessDayCutoffHour: 0,
  includeTypes: ["Fuel Dispensed"],
  fleetGroup: {
    column: "Contractor",
    valueMap: {
      "AUTOFORCE COMBINED": "COMBINED",
      "AUTOFORCE QUADS": "QUADS",
      "AUTOFORCE SUBCONTRACTORS": "SUBCONTRACTORS",
    },
    filenameTokens: FILENAME_FLEET_TOKENS,
  },
};

export const DEFAULT_PROFILES: ExportProfile[] = [FMS_PROFILE, RPS_PROFILE];

/* ------------------------------------------------------------------ */

export type IssueSeverity = "ERROR" | "WARNING" | "INFO";

export interface ImportIssue {
  /** 1-based line number in the file (header = 1); 0 = whole file. */
  row: number;
  severity: IssueSeverity;
  code: string;
  message: string;
}

export interface ImportResult {
  profile: ExportProfile | null;
  fleetGroup: string | null;
  transactions: FuelTransaction[];
  /** Rows deliberately not treated as fuel sales (e.g. other types), with reason. */
  skipped: { row: number; reason: string }[];
  issues: ImportIssue[];
  /** True when the file can be committed (no ERROR issues). */
  ok: boolean;
}

export function detectProfile(headers: string[], profiles: ExportProfile[] = DEFAULT_PROFILES): ExportProfile | null {
  const set = new Set(headers.map((h) => h.trim()));
  const matches = profiles.filter((p) => p.headerSignature.every((h) => set.has(h)));
  return matches.length === 1 ? matches[0]! : null;
}

export function detectFleetGroupFromFilename(fileName: string, profile: ExportProfile): string | null {
  const tokens = fileName.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const found = new Set<string>();
  for (const t of tokens) {
    const code = profile.fleetGroup.filenameTokens[t];
    if (code) found.add(code);
  }
  return found.size === 1 ? [...found][0]! : null;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const FMS_TIME_RE = /^(\d{1,2})-(\d{2})\s*(am|pm)?$/i;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function isValidDate(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Parse a timestamp source from a row into a naive local timestamp. Throws with a readable message. */
function readTimestamp(src: TimestampSource, get: (col: string) => string): LocalTimestamp {
  if (src.kind === "datetime") {
    const raw = get(src.column).trim();
    const m = DATETIME_RE.exec(raw);
    if (!m) throw new Error(`"${src.column}" is not a date-time: "${raw}"`);
    const [, y, mo, d, h, mi, s] = m;
    if (!isValidDate(+y!, +mo!, +d!) || +h! > 23 || +mi! > 59) throw new Error(`"${src.column}" is not a valid date-time: "${raw}"`);
    return `${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}`;
  }
  const rawDate = get(src.dateColumn).trim();
  const rawTime = get(src.timeColumn).trim();
  const dm = DATE_RE.exec(rawDate);
  if (!dm || !isValidDate(+dm[1]!, +dm[2]!, +dm[3]!)) throw new Error(`"${src.dateColumn}" is not a date: "${rawDate}"`);
  const tm = FMS_TIME_RE.exec(rawTime);
  if (!tm) throw new Error(`"${src.timeColumn}" is not a time: "${rawTime}"`);
  // The FMS export prints a 24-hour clock with a redundant am/pm suffix ("15-17 pm", "00-41 am").
  const hour = +tm[1]!;
  const minute = +tm[2]!;
  if (hour > 23 || minute > 59) throw new Error(`"${src.timeColumn}" is not a valid time: "${rawTime}"`);
  return `${rawDate}T${pad(hour)}:${pad(minute)}:00`;
}

/** Shift a naive timestamp by whole hours and return its calendar date. */
export function businessDateOf(ts: LocalTimestamp, offsetHours: number, cutoffHour: number): IsoDate {
  const [datePart, timePart] = ts.split("T") as [string, string];
  const [y, m, d] = datePart.split("-").map(Number) as [number, number, number];
  const [h, mi, s] = timePart.split(":").map(Number) as [number, number, number];
  const ms = Date.UTC(y, m - 1, d, h, mi, s) + (offsetHours - cutoffHour) * 3_600_000;
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export interface NormalizeOptions {
  fileName: string;
  /** Force the profile instead of detecting it from the header. */
  profile?: ExportProfile;
  profiles?: ExportProfile[];
  /** Force the fleet group for every row (user override at upload). */
  fleetGroupOverride?: string | null;
}

/**
 * Parse and normalise an export file. Never drops a row silently: every row
 * becomes a transaction, a `skipped` entry (with reason) or an ERROR issue.
 */
export function importTransactionsCsv(text: string, opts: NormalizeOptions): ImportResult {
  const issues: ImportIssue[] = [];
  const skipped: { row: number; reason: string }[] = [];
  const transactions: FuelTransaction[] = [];

  let rows: string[][];
  try {
    rows = parseCsv(text);
  } catch (e) {
    issues.push({ row: 0, severity: "ERROR", code: "CSV_MALFORMED", message: (e as Error).message });
    return { profile: null, fleetGroup: null, transactions, skipped, issues, ok: false };
  }
  if (rows.length === 0) {
    issues.push({ row: 0, severity: "ERROR", code: "CSV_EMPTY", message: "The file is empty" });
    return { profile: null, fleetGroup: null, transactions, skipped, issues, ok: false };
  }

  const headers = rows[0]!.map((h) => h.trim());
  const profile = opts.profile ?? detectProfile(headers, opts.profiles);
  if (!profile) {
    issues.push({
      row: 1,
      severity: "ERROR",
      code: "PROFILE_UNKNOWN",
      message: "The column headers do not match exactly one known export profile",
    });
    return { profile: null, fleetGroup: null, transactions, skipped, issues, ok: false };
  }
  const missing = profile.headerSignature.filter((h) => !headers.includes(h));
  if (missing.length) {
    issues.push({ row: 1, severity: "ERROR", code: "COLUMNS_MISSING", message: `Missing columns: ${missing.join(", ")}` });
    return { profile, fleetGroup: null, transactions, skipped, issues, ok: false };
  }

  const index = new Map(headers.map((h, i) => [h, i]));
  const filenameFleet = detectFleetGroupFromFilename(opts.fileName, profile);
  const override = opts.fleetGroupOverride ?? null;
  const seenIds = new Map<string, number>();
  const fleetGroupsSeen = new Set<string>();

  for (let r = 1; r < rows.length; r++) {
    const line = r + 1;
    const cells = rows[r]!;
    if (cells.every((c) => c.trim() === "")) continue;
    const notFuel = profile.skipRows?.find((rule) => {
      const v = (cells[index.get(rule.column) ?? -1] ?? "").trim().toUpperCase();
      return rule.equals.some((e) => e.trim().toUpperCase() === v);
    });
    if (notFuel) {
      skipped.push({ row: line, reason: notFuel.reason });
      issues.push({ row: line, severity: "INFO", code: "ROW_NOT_FUEL", message: `${notFuel.reason}: ${cells.filter((c) => c.trim()).join(", ")}` });
      continue;
    }
    if (cells.length !== headers.length) {
      issues.push({
        row: line,
        severity: "ERROR",
        code: "COLUMN_COUNT",
        message: `Expected ${headers.length} columns, found ${cells.length}`,
      });
      continue;
    }
    const get = (col: string): string => {
      const i = index.get(col);
      if (i === undefined) throw new Error(`Column "${col}" not found`);
      return cells[i] ?? "";
    };

    try {
      const c = profile.columns;
      const externalId = get(c.externalId).trim();
      if (!externalId) throw new Error(`"${c.externalId}" is blank`);

      const type = c.type ? get(c.type).trim() : null;
      if (type !== null && profile.includeTypes && !profile.includeTypes.includes(type)) {
        skipped.push({ row: line, reason: `Type "${type}" is not a fuel sale` });
        issues.push({
          row: line,
          severity: "WARNING",
          code: "TYPE_SKIPPED",
          message: `Transaction ${externalId} has type "${type}" and was not treated as a fuel sale`,
        });
        continue;
      }

      const prev = seenIds.get(externalId);
      if (prev !== undefined) {
        issues.push({
          row: line,
          severity: "ERROR",
          code: "DUPLICATE_IN_FILE",
          message: `Transaction ${externalId} already appears on line ${prev}`,
        });
        continue;
      }
      seenIds.set(externalId, line);

      const timestamp = readTimestamp(profile.timestamp, get);
      const businessDate = businessDateOf(timestamp, profile.timestampOffsetHours, profile.businessDayCutoffHour);
      let altBusinessDate: IsoDate | null = null;
      if (profile.altTimestamp) {
        const alt = readTimestamp(profile.altTimestamp, get);
        altBusinessDate = businessDateOf(alt, profile.timestampOffsetHours, profile.businessDayCutoffHour);
      }

      let litres;
      if (c.litres) {
        litres = parseDecimal(get(c.litres));
      } else if (c.creditLitres) {
        const credit = parseOptionalDecimal(get(c.creditLitres)) ?? ZERO;
        const debit = c.debitLitres ? (parseOptionalDecimal(get(c.debitLitres)) ?? ZERO) : ZERO;
        litres = credit.minus(debit);
      } else {
        throw new Error("Profile defines no litres column");
      }
      const unitPrice = parseDecimal(get(c.unitPrice));
      let amount = parseDecimal(get(c.amount));
      // Amount follows the direction of the litres (reversals are negative).
      if (litres.isNegative() && amount.isPositive()) amount = amount.negated();

      let fleetGroup: string | null = null;
      if (profile.fleetGroup.column && index.has(profile.fleetGroup.column)) {
        const raw = get(profile.fleetGroup.column).trim().toUpperCase();
        fleetGroup = profile.fleetGroup.valueMap[raw] ?? null;
        if (!fleetGroup && !override) {
          issues.push({
            row: line,
            severity: "WARNING",
            code: "FLEET_GROUP_UNMAPPED",
            message: `${profile.fleetGroup.column} "${raw}" is not mapped to a fleet group`,
          });
        }
      }
      if (!fleetGroup) fleetGroup = filenameFleet;
      if (override) fleetGroup = override;
      if (fleetGroup) fleetGroupsSeen.add(fleetGroup);

      transactions.push({
        id: `${profile.code}:${externalId}`,
        profileCode: profile.code,
        sourceFile: opts.fileName,
        sourceRow: line,
        externalId,
        businessDate,
        timestamp,
        altBusinessDate,
        depot: get(c.depot).trim(),
        fleetGroup,
        registration: get(c.registration).trim().toUpperCase(),
        vehicle: get(c.vehicle).trim(),
        litres,
        unitPrice,
        amount,
        type,
      });
    } catch (e) {
      const msg = e instanceof DecimalParseError ? `Invalid number "${e.input}"` : (e as Error).message;
      issues.push({ row: line, severity: "ERROR", code: "ROW_INVALID", message: msg });
    }
  }

  if (transactions.some((t) => !t.fleetGroup)) {
    issues.push({
      row: 0,
      severity: "WARNING",
      code: "FLEET_GROUP_UNKNOWN",
      message: "Some rows have no fleet group; choose one at upload or add a mapping",
    });
  }

  const fleetGroup = fleetGroupsSeen.size === 1 ? [...fleetGroupsSeen][0]! : null;
  return {
    profile,
    fleetGroup,
    transactions,
    skipped,
    issues,
    ok: !issues.some((i) => i.severity === "ERROR"),
  };
}
