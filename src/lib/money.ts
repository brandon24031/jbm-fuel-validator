/**
 * Exact decimal arithmetic for litres, prices and Rand amounts.
 *
 * RULE: no JavaScript `number` is ever used in a calculation path. Every
 * quantity is parsed from its source string straight into a Decimal.
 */
import DecimalBase from "decimal.js";

export const Decimal = DecimalBase.clone({
  precision: 40,
  rounding: DecimalBase.ROUND_HALF_UP,
  toExpNeg: -30,
  toExpPos: 30,
});
export type Decimal = InstanceType<typeof Decimal>;

export type RoundingMode = "HALF_UP" | "HALF_EVEN" | "DOWN";

const ROUNDING: Record<RoundingMode, DecimalBase.Rounding> = {
  HALF_UP: DecimalBase.ROUND_HALF_UP,
  HALF_EVEN: DecimalBase.ROUND_HALF_EVEN,
  DOWN: DecimalBase.ROUND_DOWN,
};

export const ZERO = new Decimal(0);

export class DecimalParseError extends Error {
  constructor(public readonly input: string) {
    super(`Not a valid decimal number: "${input}"`);
    this.name = "DecimalParseError";
  }
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * Strictly parse a numeric string as found in exports and invoices.
 * Accepts: "1,234.56", "R1,234.5600", " 30.72 ", "-400", "(12.00)" (negative).
 * Rejects anything else (letters, multiple dots, empty) by throwing.
 */
export function parseDecimal(raw: string): Decimal {
  let s = raw.trim();
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1).trim();
  }
  s = s.replace(/^R\s*/i, "").replace(/[,\s]/g, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!NUMERIC.test(s)) throw new DecimalParseError(raw);
  const d = new Decimal(s);
  return negative ? d.negated() : d;
}

/** Parse, returning null for blank input instead of throwing. */
export function parseOptionalDecimal(raw: string | undefined | null): Decimal | null {
  if (raw === undefined || raw === null || raw.trim() === "") return null;
  return parseDecimal(raw);
}

/** Number of digits after the decimal point in a numeric source string. */
export function decimalPlacesOf(raw: string): number {
  const s = raw.replace(/[^0-9.]/g, "");
  const i = s.indexOf(".");
  return i === -1 ? 0 : s.length - i - 1;
}

export function round(value: Decimal, dp: number, mode: RoundingMode = "HALF_UP"): Decimal {
  return value.toDecimalPlaces(dp, ROUNDING[mode]);
}

export function sum(values: Iterable<Decimal>): Decimal {
  let total = ZERO;
  for (const v of values) total = total.plus(v);
  return total;
}

/** |a - b| <= tolerance */
export function withinTolerance(a: Decimal, b: Decimal, tolerance: Decimal): boolean {
  return a.minus(b).abs().lte(tolerance);
}

/** Canonical string for use in keys and storage: fixed number of decimals. */
export function fixed(value: Decimal, dp = 4): string {
  return value.toFixed(dp);
}

export function formatRand(value: Decimal, dp = 2): string {
  const negative = value.isNegative();
  const [int, frac] = value.abs().toFixed(dp).split(".");
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}R${grouped}${frac !== undefined ? "." + frac : ""}`;
}

export function formatLitres(value: Decimal, dp = 2): string {
  const negative = value.isNegative();
  const [int, frac] = value.abs().toFixed(dp).split(".");
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${grouped}${frac !== undefined ? "." + frac : ""} L`;
}
