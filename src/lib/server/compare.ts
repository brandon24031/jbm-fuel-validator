import "server-only";
import { cache } from "react";
import { compare, type Comparison } from "@/lib/compare/pipeline";
import { tracksVehicle, type TmsKind, type TmsRecord } from "@/lib/ingest/tms";
import { refNumber, type CompareSettings } from "@/lib/compare/tmsMatch";
import type { Invoice, ReferenceData, ValidationSettings } from "@/lib/domain/types";
import { prisma } from "./db";
import { loadReferenceData } from "./reference";
import { getSetting, toCompareSettings, toValidationSettings } from "./settings";
import { invoiceToDomain, tmsToDomain, txnToDomain } from "./convert";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function shiftDate(d: string, days: number): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

export interface ComparePeriod {
  from: string;
  to: string;
}

/** Period from the query string; default = the latest 7 days that both the TMS and FMS/RPS have data for. */
export async function comparePeriod(q: { from?: string; to?: string }): Promise<ComparePeriod> {
  if (q.from && q.to && ISO.test(q.from) && ISO.test(q.to)) return q.from <= q.to ? { from: q.from, to: q.to } : { from: q.to, to: q.from };
  const [t, s] = await Promise.all([prisma.tmsRecord.aggregate({ where: { kind: "FLEET" }, _max: { date: true } }), prisma.fuelTransaction.aggregate({ _max: { businessDate: true } })]);
  const ends = [t._max.date, s._max.businessDate].filter((x): x is string => !!x).sort();
  const latest = ends[0] ?? new Date().toISOString().slice(0, 10);
  const to = q.to && ISO.test(q.to) ? q.to : latest;
  const from = q.from && ISO.test(q.from) && q.from <= to ? q.from : shiftDate(to, -6);
  return { from, to };
}

export interface LoadedComparison {
  c: Comparison;
  /** The period asked for; c.period is the part of it that both the TMS and FMS/RPS cover (what is compared). */
  requested: ComparePeriod;
  /** Why c.period is shorter than the requested period ("TMS ends 2026-11-30"); empty when it is not. */
  shortenedBy: string[];
  invoiceCoverage: { from: string; to: string } | null;
  pendingInvoices: number;
  coverage: { source: string; from: string | null; to: string | null }[];
  siteName: Map<string, string>;
  /** Sites created automatically from imported data that an administrator has not completed yet. */
  newSites: { id: string; name: string; discoveredFrom: string | null }[];
  accountName: Map<string, string>;
  /** Confirmed invoices dated in the compared period (what the invoice step used) */
  invoices: Invoice[];
  reference: ReferenceData;
  settings: { compare: CompareSettings; validation: ValidationSettings };
}

/** Load everything for the period and compare. Cached per request (page + export share one run). */
export const loadComparison = cache(async (reqFrom: string, reqTo: string): Promise<LoadedComparison> => {
  const [validation, comparison, reference, fleetCov, sysCov] = await Promise.all([
    getSetting("validation"),
    getSetting("comparison"),
    loadReferenceData(),
    prisma.tmsRecord.aggregate({ where: { kind: "FLEET" }, _min: { date: true }, _max: { date: true } }),
    prisma.fuelTransaction.groupBy({ by: ["profileCode"], _min: { businessDate: true }, _max: { businessDate: true }, orderBy: { profileCode: "asc" } }),
  ]);
  // Compare only the days the TMS and EVERY FMS/RPS export have data for: a day one export has not reached yet would
  // make every fill at its sites a "gap" that is really just data not imported yet. An export with no data at all in
  // the period (no longer used) does not shorten it.
  const shortenedBy: string[] = [];
  let from = reqFrom;
  let to = reqTo;
  const sides = [
    { name: "TMS", min: fleetCov._min.date, max: fleetCov._max.date },
    ...sysCov.map((x) => ({ name: x.profileCode, min: x._min.businessDate, max: x._max.businessDate })),
  ];
  for (const x of sides) {
    if (!x.min || !x.max) continue;
    if (x.max < reqFrom || x.min > reqTo) { shortenedBy.push(`no ${x.name} data in this period`); continue; }
    if (x.min > from && x.min <= to) { from = x.min; shortenedBy.push(`${x.name} starts ${x.min}`); }
    if (x.max < to && x.max >= from) { to = x.max; shortenedBy.push(`${x.name} ends ${x.max}`); }
  }
  if (from > to) { from = reqFrom; to = reqTo; shortenedBy.length = 0; }
  const cs = toCompareSettings(comparison);
  const vs = toValidationSettings(validation);
  // Records just outside the period can be the partner of a record inside it (date window, diagnostics).
  const margin = Math.max(cs.dateWindowDays, vs.diagnosticDays) + 1;
  const lo = shiftDate(from, -margin);
  const hi = shiftDate(to, margin);
  const [tmsRows, txRows, altRows, invRows, pendingInvoices, sites, vehicles, tmsCov, txCov, invCov] = await Promise.all([
    prisma.tmsRecord.findMany({ where: { date: { gte: lo, lte: hi } }, include: { importFile: { select: { originalName: true } } } }),
    prisma.fuelTransaction.findMany({ where: { businessDate: { gte: lo, lte: hi } }, include: { importFile: { select: { originalName: true } } } }),
    prisma.fuelTransaction.findMany({ where: { altBusinessDate: { gte: from, lte: to }, OR: [{ businessDate: { lt: lo } }, { businessDate: { gt: hi } }] }, include: { importFile: { select: { originalName: true } } } }),
    prisma.invoice.findMany({ where: { reviewStatus: "CONFIRMED", date: { gte: from, lte: to } }, include: { lines: true, importFile: { select: { originalName: true } } } }),
    prisma.invoice.count({ where: { reviewStatus: "PENDING", date: { gte: from, lte: to } } }),
    prisma.site.findMany({ select: { id: true, name: true, tmsStationNames: true, needsSetup: true, discoveredFrom: true, _count: { select: { mappingRules: { where: { exclude: false } } } } }, orderBy: { name: "asc" } }),
    prisma.tmsRecord.groupBy({ by: ["regKey", "kind", "subcontractor"] }),
    prisma.tmsRecord.groupBy({ by: ["kind"], _min: { date: true }, _max: { date: true }, orderBy: { kind: "asc" } }),
    prisma.fuelTransaction.groupBy({ by: ["profileCode"], _min: { businessDate: true }, _max: { businessDate: true } }),
    prisma.invoice.aggregate({ where: { reviewStatus: "CONFIRMED" }, _min: { date: true }, _max: { date: true } }),
  ]);
  // Other versions of the same invoice numbers dated outside the period: a re-issue under the same number with another
  // date must still block counting either version (the engine sees every version, counts only those in the period).
  const invNumbers = [...new Set(invRows.map((i) => i.number))];
  const otherVersions = invNumbers.length
    ? await prisma.invoice.findMany({ where: { reviewStatus: "CONFIRMED", number: { in: invNumbers }, NOT: { date: { gte: from, lte: to } } }, include: { lines: true, importFile: { select: { originalName: true } } } })
    : [];
  const tms: TmsRecord[] = tmsRows.map((t) => tmsToDomain(t, t.importFile.originalName));
  // The pump record an order's fill refers to, when it is dated outside the loaded window.
  const loaded = new Set([...txRows, ...altRows].map((x) => x.id));
  const refs = [...new Set(tms.flatMap((t) => (t.order?.transactionRef ? [refNumber(t.order.transactionRef)] : [])))];
  const refRows = refs.length
    ? (await prisma.fuelTransaction.findMany({ where: { externalId: { in: refs } }, include: { importFile: { select: { originalName: true } } } })).filter((x) => !loaded.has(x.id))
    : [];
  const invoices = [...invRows, ...otherVersions].map(invoiceToDomain);
  const c = compare({
    period: { from, to },
    tms,
    transactions: [...txRows, ...altRows, ...refRows].map(txnToDomain),
    invoices,
    reference,
    validation: vs,
    compare: cs,
    // A TMS station is compared only once its site has an FMS/RPS export (a depot mapped to it); until then its
    // fills are "station has no FMS/RPS export", never gaps.
    tmsStations: sites.filter((s) => s._count.mappingRules > 0).map((s) => ({ siteId: s.id, names: s.tmsStationNames })),
    invoiceCoverage: invCov._min.date && invCov._max.date ? { from: invCov._min.date, to: invCov._max.date } : null,
    tmsVehicles: new Set(vehicles.filter((v) => tracksVehicle({ kind: v.kind as TmsKind, order: { subcontractor: v.subcontractor ?? "" } })).map((v) => v.regKey)),
  });
  return {
    c,
    requested: { from: reqFrom, to: reqTo },
    shortenedBy,
    invoiceCoverage: invCov._min.date && invCov._max.date ? { from: invCov._min.date, to: invCov._max.date } : null,
    pendingInvoices,
    coverage: [
      { source: "TMS", from: tmsCov.find((x) => x.kind === "FLEET")?._min.date ?? null, to: tmsCov.find((x) => x.kind === "FLEET")?._max.date ?? null },
      ...tmsCov.filter((x) => x.kind === "SUBCONTRACTOR").map((x) => ({ source: "TMS orders", from: x._min.date, to: x._max.date })),
      ...txCov.map((x) => ({ source: x.profileCode, from: x._min.businessDate, to: x._max.businessDate })), { source: "Invoices", from: invCov._min.date, to: invCov._max.date }],
    siteName: new Map(sites.map((s) => [s.id, s.name])),
    newSites: sites.filter((s) => s.needsSetup).map((s) => ({ id: s.id, name: s.name, discoveredFrom: s.discoveredFrom })),
    accountName: new Map(reference.accounts.map((a) => [a.id, a.name])),
    invoices: invoices.filter((i) => i.date >= from && i.date <= to),
    reference,
    settings: { compare: cs, validation: vs },
  };
});
