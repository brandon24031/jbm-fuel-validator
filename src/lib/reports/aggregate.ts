/**
 * Report aggregation over validated batch results. Pure and exact (decimal.js): no database here.
 * Every figure comes from a saved batch group (BatchMatch) or a transaction a batch placed in a group;
 * which batch's figures count is decided before this (see claim()).
 */
import { Decimal, sum } from "@/lib/money";

export interface ReportSplit { categoryId: string; transactionCount: number; litres: Decimal; amount: Decimal }

export interface ReportMatch {
  key: string;
  month: string; // YYYY-MM
  businessDate: string;
  supplierId: string;
  supplierName: string;
  siteId: string;
  siteName: string;
  accountId: string;
  accountName: string;
  status: string;
  transactionCount: number;
  litres: Decimal;
  expectedAmount: Decimal | null;
  invoiceNumber: string | null;
  invoiceQuantity: Decimal | null;
  invoiceExclTotal: Decimal | null;
  invoiceInclTotal: Decimal | null;
  litreVariance: Decimal | null;
  amountVariance: Decimal | null;
  categorySplit: ReportSplit[];
  batchId: string;
  batchNumber: number;
  provisional: boolean;
}

export interface ReportTxn {
  id: string;
  month: string;
  businessDate: string;
  vehicle: string;
  registration: string;
  fleetGroup: string | null;
  categoryId: string | null;
  litres: Decimal;
  amount: Decimal;
  provisional: boolean;
}

const ZERO = new Decimal(0);
const sumOf = <T>(xs: T[], f: (x: T) => Decimal | null) => sum(xs.map((x) => f(x) ?? ZERO));

/**
 * Batches in priority order (approved newest first, then provisional newest first) claim keys:
 * the first batch to claim a key wins, so overlapping batches never count the same fuel twice.
 */
export function claim<T>(batchesInPriority: { id: string; items: T[] }[], keyOf: (item: T) => string): T[] {
  const taken = new Set<string>();
  const out: T[] = [];
  for (const b of batchesInPriority) {
    const mine = new Set<string>();
    for (const item of b.items) {
      const k = keyOf(item);
      if (taken.has(k)) continue;
      mine.add(k);
      out.push(item);
    }
    for (const k of mine) taken.add(k);
  }
  return out;
}

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

export interface SplitCell { transactionCount: number; litres: Decimal; amount: Decimal }
export interface MonthSplitRow { month: string; cells: Record<string, SplitCell>; total: SplitCell; provisional: boolean }

/** Fuel split per month and category (amounts are contract-price amounts, as split in each batch). */
export function monthlySplit(matches: ReportMatch[], months: string[], categoryIds: string[]): { rows: MonthSplitRow[]; total: MonthSplitRow } {
  const empty = (): SplitCell => ({ transactionCount: 0, litres: ZERO, amount: ZERO });
  const add = (a: SplitCell, s: { transactionCount: number; litres: Decimal; amount: Decimal }) => ({ transactionCount: a.transactionCount + s.transactionCount, litres: a.litres.plus(s.litres), amount: a.amount.plus(s.amount) });
  const ids = [...categoryIds, ...new Set(matches.flatMap((m) => m.categorySplit.map((s) => s.categoryId)).filter((c) => !categoryIds.includes(c)))];
  const build = (month: string, ms: ReportMatch[]): MonthSplitRow => {
    const cells: Record<string, SplitCell> = Object.fromEntries(ids.map((c) => [c, empty()]));
    let total = empty();
    for (const m of ms) for (const s of m.categorySplit) {
      cells[s.categoryId] = add(cells[s.categoryId] ?? empty(), s);
      total = add(total, s);
    }
    return { month, cells, total, provisional: ms.some((m) => m.provisional) };
  };
  return { rows: months.map((mo) => build(mo, matches.filter((m) => m.month === mo))), total: build("Total", matches) };
}

export interface SpendRow {
  supplierId: string; supplierName: string; siteId: string; siteName: string;
  groups: number; transactions: number; litres: Decimal; expectedAmount: Decimal;
  invoices: number; invoicedQuantity: Decimal; invoicedExcl: Decimal; invoicedIncl: Decimal; amountVariance: Decimal; uninvoicedLitres: Decimal;
}

/** Spend per supplier site: what was dispensed, what the contract price says it costs, and what was invoiced. */
export function spendBySite(matches: ReportMatch[]): SpendRow[] {
  const groups = new Map<string, ReportMatch[]>();
  for (const m of matches) groups.set(`${m.supplierId}|${m.siteId}`, [...(groups.get(`${m.supplierId}|${m.siteId}`) ?? []), m]);
  return [...groups.values()]
    .map((ms) => ({
      supplierId: ms[0]!.supplierId, supplierName: ms[0]!.supplierName, siteId: ms[0]!.siteId, siteName: ms[0]!.siteName,
      groups: ms.length,
      transactions: ms.reduce((n, m) => n + m.transactionCount, 0),
      litres: sumOf(ms, (m) => m.litres),
      expectedAmount: sumOf(ms, (m) => m.expectedAmount),
      invoices: new Set(ms.map((m) => m.invoiceNumber).filter(Boolean)).size,
      invoicedQuantity: sumOf(ms, (m) => m.invoiceQuantity),
      invoicedExcl: sumOf(ms, (m) => m.invoiceExclTotal),
      invoicedIncl: sumOf(ms, (m) => m.invoiceInclTotal),
      // Same definition as a batch's net amount variance: everything invoiced minus everything dispensed at contract price.
      amountVariance: sumOf(ms, (m) => m.invoiceExclTotal).minus(sumOf(ms, (m) => m.expectedAmount)),
      uninvoicedLitres: sumOf(ms.filter((m) => m.status === "UNINVOICED"), (m) => m.litres),
    }))
    .sort((a, b) => a.supplierName.localeCompare(b.supplierName) || a.siteName.localeCompare(b.siteName));
}

/** Net figures use the same definitions as a batch's totals (invoiced − dispensed over every group). */
export interface VarianceMonth {
  month: string; groups: number; matched: number; priceVariance: number; qtyVariance: number; amountVariance: number; uninvoiced: number; noTransactions: number;
  netLitreVariance: Decimal; netAmountVariance: Decimal; provisional: boolean;
}

/** Match outcomes and net variances per month. */
export function variancesByMonth(matches: ReportMatch[], months: string[]): VarianceMonth[] {
  return months.map((month) => {
    const ms = matches.filter((m) => m.month === month);
    const count = (s: string) => ms.filter((m) => m.status === s).length;
    return {
      month, groups: ms.length, matched: count("MATCHED"), priceVariance: count("PRICE_VARIANCE"), qtyVariance: count("QTY_VARIANCE"), amountVariance: count("AMOUNT_VARIANCE"),
      uninvoiced: count("UNINVOICED"), noTransactions: count("NO_TRANSACTIONS"),
      // Same definitions as a batch's totals: invoiced minus dispensed over every group, so uninvoiced fuel counts as negative.
      netLitreVariance: sumOf(ms, (m) => m.invoiceQuantity).minus(sumOf(ms, (m) => m.litres)),
      netAmountVariance: sumOf(ms, (m) => m.invoiceExclTotal).minus(sumOf(ms, (m) => m.expectedAmount)),
      provisional: ms.some((m) => m.provisional),
    };
  });
}

/** The groups with the largest money variance (either direction), then the largest litre variance. */
export function largestVariances(matches: ReportMatch[], n: number): ReportMatch[] {
  return matches
    .filter((m) => (m.amountVariance && !m.amountVariance.isZero()) || (m.litreVariance && !m.litreVariance.isZero()))
    .sort((a, b) => (b.amountVariance?.abs() ?? ZERO).cmp(a.amountVariance?.abs() ?? ZERO) || (b.litreVariance?.abs() ?? ZERO).cmp(a.litreVariance?.abs() ?? ZERO) || a.key.localeCompare(b.key))
    .slice(0, n);
}

export interface VehicleRow {
  /** The registration (or, when an export gives none, the vehicle / unit name) that identifies the vehicle. */
  registration: string; units: string[]; fleetGroup: string | null; categoryId: string | null;
  fills: number; litres: Decimal; amount: Decimal; averageFill: Decimal; first: string; last: string; provisional: boolean;
}

const regKey = (t: ReportTxn) => t.registration.replace(/[\s-]/g, "").toUpperCase() || t.vehicle.trim().toUpperCase();

/**
 * Fuel per vehicle, identified by fleet group + registration (some exports put the fleet name in the vehicle field);
 * the vehicle / unit name is used only when a row has no registration. Amounts as charged in the export.
 */
export function vehicleUsage(txns: ReportTxn[]): VehicleRow[] {
  const groups = new Map<string, ReportTxn[]>();
  for (const t of txns) {
    const k = `${t.fleetGroup ?? ""}|${regKey(t)}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  return [...groups.values()]
    .map((ts) => {
      const litres = sumOf(ts, (t) => t.litres);
      const cats = [...new Set(ts.map((t) => t.categoryId))];
      const dates = ts.map((t) => t.businessDate).sort();
      return {
        registration: regKey(ts[0]!), units: [...new Set(ts.map((t) => t.vehicle.trim()).filter(Boolean))].sort(), fleetGroup: ts[0]!.fleetGroup,
        categoryId: cats.length === 1 ? cats[0]! : null,
        fills: ts.length, litres, amount: sumOf(ts, (t) => t.amount), averageFill: litres.div(ts.length).toDecimalPlaces(2),
        first: dates[0]!, last: dates[dates.length - 1]!, provisional: ts.some((t) => t.provisional),
      };
    })
    .sort((a, b) => b.litres.cmp(a.litres) || a.registration.localeCompare(b.registration));
}
