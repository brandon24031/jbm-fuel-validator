/**
 * Discrepancy diagnostics. These produce SUGGESTIONS for a human reviewer;
 * they never alter a figure or a status.
 */
import type { Decimal } from "@/lib/money";

/** Litres -> integer ten-thousandths of a litre, exactly. */
export function toScaled(d: Decimal): bigint {
  const s = d.toFixed(4);
  const negative = s.startsWith("-");
  const [int, frac] = (negative ? s.slice(1) : s).split(".") as [string, string];
  const v = BigInt(int) * 10000n + BigInt(frac);
  return negative ? -v : v;
}

export interface SubsetCandidate {
  id: string;
  litres: Decimal;
}

export interface SubsetSearchResult {
  solutions: string[][];
  /** True when the candidate list was too large to search exhaustively at the requested depth. */
  truncated: boolean;
}

const LIMITS: Record<number, number> = { 1: 100_000, 2: 2_000, 3: 150 };

/**
 * Find combinations of up to `maxSize` candidates whose litres sum to
 * `target` within `tolerance`. Smallest combinations first; at most
 * `maxSolutions` returned. Deterministic (candidates sorted by id).
 */
export function findSubsets(
  candidates: SubsetCandidate[],
  target: Decimal,
  tolerance: Decimal,
  maxSize: number,
  maxSolutions = 3,
): SubsetSearchResult {
  const items = [...candidates].sort((a, b) => a.id.localeCompare(b.id)).map((c) => ({ id: c.id, v: toScaled(c.litres) }));
  const t = toScaled(target);
  const tol = toScaled(tolerance);
  const hit = (s: bigint) => (s - t <= tol && t - s <= tol);
  const solutions: string[][] = [];
  let truncated = false;
  const n = items.length;

  for (let size = 1; size <= maxSize && solutions.length < maxSolutions; size++) {
    if (n > (LIMITS[size] ?? 0)) {
      truncated = true;
      break;
    }
    if (size === 1) {
      for (const a of items) if (hit(a.v)) solutions.push([a.id]);
    } else if (size === 2) {
      for (let i = 0; i < n && solutions.length < maxSolutions; i++)
        for (let j = i + 1; j < n && solutions.length < maxSolutions; j++)
          if (hit(items[i]!.v + items[j]!.v)) solutions.push([items[i]!.id, items[j]!.id]);
    } else if (size === 3) {
      for (let i = 0; i < n && solutions.length < maxSolutions; i++)
        for (let j = i + 1; j < n && solutions.length < maxSolutions; j++)
          for (let k = j + 1; k < n && solutions.length < maxSolutions; k++)
            if (hit(items[i]!.v + items[j]!.v + items[k]!.v)) solutions.push([items[i]!.id, items[j]!.id, items[k]!.id]);
    }
  }
  return { solutions: solutions.slice(0, maxSolutions), truncated };
}

export type DiagnosticCode =
  | "ALT_DATE_MATCH"
  | "EXTRA_TRANSACTIONS_EXPLAIN"
  | "MISSING_TRANSACTIONS_EXPLAIN"
  | "BILLED_UNDER_OTHER_GROUP"
  | "LINES_COMBINED_MATCH"
  | "SEARCH_TRUNCATED";

export interface Diagnostic {
  code: DiagnosticCode;
  message: string;
  transactionIds?: string[];
  relatedMatchKeys?: string[];
}
