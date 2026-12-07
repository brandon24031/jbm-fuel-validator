/**
 * Fuel split: assign each transaction to a category (QUADS / SUBCONTRACTORS /
 * COMBINED / OWN FLEET, or whatever is configured) and split Rand amounts so
 * that the parts always add up exactly to the whole.
 */
import { Decimal, ZERO } from "@/lib/money";
import type { CategoryRule, FuelTransaction, ReferenceData } from "@/lib/domain/types";
import { norm } from "./resolve";

function fieldValue(t: FuelTransaction, field: CategoryRule["field"]): string {
  switch (field) {
    case "fleetGroup":
      return t.fleetGroup ?? "";
    case "vehicle":
      return t.vehicle;
    case "registration":
      return t.registration;
    case "depot":
      return t.depot;
  }
}

/**
 * Category id for a transaction no rule matches. It is never a configured
 * category: such transactions raise an UNCATEGORISED_TRANSACTION error and the
 * comparison shows them as Uncategorised until a rule covers them. There is no silent default.
 */
export const UNCATEGORISED = "UNCATEGORISED";
export const UNCATEGORISED_NAME = "Uncategorised";

export function categorize(t: FuelTransaction, ref: ReferenceData): { categoryId: string; ruleId: string | null } {
  for (const rule of ref.categoryRules) {
    const v = norm(fieldValue(t, rule.field));
    const target = norm(rule.value);
    const hit =
      rule.operator === "equals" ? v === target : rule.operator === "startsWith" ? v.startsWith(target) : v.includes(target);
    if (hit) return { categoryId: rule.categoryId, ruleId: rule.id };
  }
  return { categoryId: UNCATEGORISED, ruleId: null };
}

/**
 * Split `total` across parts in proportion to `weights`, at `dp` decimals,
 * using largest-remainder rounding so the parts sum to `total` exactly.
 */
export function allocate(total: Decimal, weights: Decimal[], dp: number): Decimal[] {
  if (weights.length === 0) return [];
  const sumW = weights.reduce((a, w) => a.plus(w), ZERO);
  if (sumW.isZero()) {
    // Nothing to weight by: put everything on the first part (only happens when total is also ~0).
    return weights.map((_, i) => (i === 0 ? total.toDecimalPlaces(dp) : ZERO));
  }
  const unit = new Decimal(1).div(new Decimal(10).pow(dp));
  const raw = weights.map((w) => total.times(w).div(sumW));
  const floors = raw.map((r) => r.toDecimalPlaces(dp, Decimal.ROUND_FLOOR));
  let remainderUnits = total.minus(floors.reduce((a, f) => a.plus(f), ZERO)).div(unit).round().toNumber();
  const order = raw
    .map((r, i) => ({ i, frac: r.minus(floors[i]!) }))
    .sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);
  const out = [...floors];
  for (let k = 0; remainderUnits > 0; k = (k + 1) % order.length, remainderUnits--) {
    out[order[k]!.i] = out[order[k]!.i]!.plus(unit);
  }
  return out;
}
