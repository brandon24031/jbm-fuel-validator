import type { IsoDate, ReferenceData } from "@/lib/domain/types";

/** Same rule as the engine: a price for the site + account whose period covers the date. */
export function contractPriceExists(ref: ReferenceData, siteId: string, accountId: string, date: IsoDate): boolean {
  return ref.contractPrices.some((c) => c.siteId === siteId && c.accountId === accountId && c.effectiveFrom <= date && (c.effectiveTo === null || c.effectiveTo >= date));
}
