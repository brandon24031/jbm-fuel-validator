import "server-only";
import { Decimal } from "@/lib/money";
import { UNCATEGORISED, UNCATEGORISED_NAME } from "@/lib/reconcile/categorize";
import {
  claim, largestVariances, monthlySplit, monthsBetween, spendBySite, variancesByMonth, vehicleUsage,
  type ReportMatch, type ReportTxn,
} from "@/lib/reports/aggregate";
import { prisma } from "../db";

export interface ReportParams { from: string; to: string; provisional: boolean }

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const D = (v: { toString(): string }) => new Decimal(v.toString());
const DN = (v: { toString(): string } | null) => (v == null ? null : D(v));

/** Default: the six months up to the latest month any batch covers (or this month). */
export async function defaultReportParams(q: { from?: string; to?: string; provisional?: string }): Promise<ReportParams> {
  const latest = await prisma.validationBatch.aggregate({ where: { status: { in: ["APPROVED", "IN_REVIEW"] } }, _max: { periodTo: true }, _min: { periodFrom: true } });
  const to = q.to && MONTH.test(q.to) ? q.to : (latest._max.periodTo ?? new Date().toISOString()).slice(0, 7);
  const [y, m] = to.split("-").map(Number) as [number, number];
  const back = new Date(Date.UTC(y, m - 1 - 5, 1)).toISOString().slice(0, 7);
  // Start at the first month any batch covers, if that is within the six months.
  const first = latest._min.periodFrom?.slice(0, 7);
  let from = q.from && MONTH.test(q.from) ? q.from : first && first > back ? first : back;
  if (from > to) from = to;
  return { from, to, provisional: q.provisional === "1" };
}

export async function loadReport(p: ReportParams) {
  const fromDate = `${p.from}-01`;
  const toDate = `${p.to}-31`;
  const statuses = p.provisional ? (["APPROVED", "IN_REVIEW"] as const) : (["APPROVED"] as const);
  const batches = await prisma.validationBatch.findMany({
    where: { status: { in: [...statuses] }, periodFrom: { lte: toDate }, periodTo: { gte: fromDate } },
    select: { id: true, number: true, version: true, name: true, status: true, periodFrom: true, periodTo: true, approvedAt: true, runAt: true, approvedBy: true },
  });
  // Priority: approved (newest approval first), then in review (newest run first).
  batches.sort((a, b) =>
    a.status !== b.status ? (a.status === "APPROVED" ? -1 : 1)
    : a.status === "APPROVED" ? (b.approvedAt?.getTime() ?? 0) - (a.approvedAt?.getTime() ?? 0)
    : b.runAt.getTime() - a.runAt.getTime());
  const ids = batches.map((b) => b.id);
  const byId = new Map(batches.map((b) => [b.id, b]));

  const [matchRows, placementRows, categories, txInPeriod] = await Promise.all([
    prisma.batchMatch.findMany({ where: { batchId: { in: ids }, businessDate: { gte: fromDate, lte: toDate } }, orderBy: [{ businessDate: "asc" }, { sortOrder: "asc" }] }),
    prisma.batchTransaction.findMany({ where: { batchId: { in: ids } } }),
    prisma.fuelCategory.findMany({ orderBy: { sortOrder: "asc" } }),
    prisma.fuelTransaction.findMany({ where: { businessDate: { gte: fromDate, lte: toDate } }, select: { id: true, businessDate: true, vehicle: true, registration: true, fleetGroup: true, litres: true, amount: true } }),
  ]);

  const toMatch = (r: (typeof matchRows)[number]): ReportMatch => ({
    key: r.key, month: r.businessDate.slice(0, 7), businessDate: r.businessDate,
    supplierId: r.supplierId, supplierName: r.supplierName, siteId: r.siteId, siteName: r.siteName, accountId: r.accountId, accountName: r.accountName,
    status: r.status, transactionCount: r.transactionCount, litres: D(r.transactionLitres), expectedAmount: DN(r.expectedAmount),
    invoiceNumber: r.invoiceNumber, invoiceQuantity: DN(r.invoiceQuantity), invoiceExclTotal: DN(r.invoiceExclTotal), invoiceInclTotal: DN(r.invoiceInclTotal),
    litreVariance: DN(r.litreVariance), amountVariance: DN(r.amountVariance),
    categorySplit: (r.categorySplit as { categoryId: string; transactionCount: number; litres: string; amount: string }[]).map((s) => ({ categoryId: s.categoryId, transactionCount: s.transactionCount, litres: D(s.litres), amount: D(s.amount) })),
    batchId: r.batchId, batchNumber: byId.get(r.batchId)!.number, provisional: byId.get(r.batchId)!.status !== "APPROVED",
  });
  const matches = claim(batches.map((b) => ({ id: b.id, items: matchRows.filter((r) => r.batchId === b.id).map(toMatch) })), (m) => m.key);

  // Transactions in the period, each counted for the first batch (in priority order) that placed it.
  const txById = new Map(txInPeriod.map((t) => [t.id, t]));
  const placed = claim(
    batches.map((b) => ({ id: b.id, items: placementRows.filter((r) => r.batchId === b.id && txById.has(r.transactionId)) })),
    (r) => r.transactionId,
  );
  const txns: ReportTxn[] = placed
    .filter((r) => r.bucket === "MATCH")
    .map((r) => {
      const t = txById.get(r.transactionId)!;
      return { id: t.id, month: t.businessDate.slice(0, 7), businessDate: t.businessDate, vehicle: t.vehicle, registration: t.registration, fleetGroup: t.fleetGroup, categoryId: r.categoryId, litres: D(t.litres), amount: D(t.amount), provisional: byId.get(r.batchId)!.status !== "APPROVED" };
    });

  const placedIds = new Set(placed.map((r) => r.transactionId));
  const approvedPlaced = placed.filter((r) => byId.get(r.batchId)!.status === "APPROVED");
  const coverage = {
    transactions: txInPeriod.length,
    approved: approvedPlaced.length,
    approvedExcluded: approvedPlaced.filter((r) => r.bucket === "EXCLUDED").length,
    approvedHeld: approvedPlaced.filter((r) => r.bucket === "EXCEPTION").length,
    provisional: placed.length - approvedPlaced.length,
    notInBatch: txInPeriod.length - placed.length,
    notInBatchDates: [...new Set(txInPeriod.filter((t) => !placedIds.has(t.id)).map((t) => t.businessDate))].sort(),
  };

  const months = monthsBetween(p.from, p.to);
  const categoryList = [...categories.map((c) => ({ id: c.id, name: c.name })), { id: UNCATEGORISED, name: UNCATEGORISED_NAME }];
  const usedBatchIds = new Set([...matches.map((m) => m.batchId), ...placed.map((r) => r.batchId)]);
  return {
    params: p,
    months,
    categories: categoryList,
    batches: batches.filter((b) => usedBatchIds.has(b.id)),
    coverage,
    split: monthlySplit(matches, months, categories.map((c) => c.id)),
    spend: spendBySite(matches),
    variances: variancesByMonth(matches, months),
    largest: largestVariances(matches, 20),
    vehicles: vehicleUsage(txns),
    hasProvisional: matches.some((m) => m.provisional) || txns.some((t) => t.provisional),
  };
}

export type Report = Awaited<ReturnType<typeof loadReport>>;
