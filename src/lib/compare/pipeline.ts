/**
 * The three-way comparison: TMS -> FMS/RPS -> invoice. Pure, no I/O.
 *
 *   Stage 1 (tmsMatch): every TMS fill against the pump transactions, per vehicle.
 *   Stage 2 (reconcile engine): the pump transactions, grouped per supplier / site / account / day / price,
 *           against the confirmed invoice lines.
 *
 * The result is only comparisons and summaries for reporting: it changes no data.
 */
import { Decimal, sum, ZERO } from "@/lib/money";
import type { FuelTransaction, Invoice, IsoDate, ReferenceData, ValidationSettings } from "@/lib/domain/types";
import { reconcile, type BatchResult, type MatchResult, type MatchStatus } from "@/lib/reconcile/engine";
import { resolveTransaction } from "@/lib/reconcile/resolve";
import { categorize, UNCATEGORISED, UNCATEGORISED_NAME } from "@/lib/reconcile/categorize";
import { isSubcontractor, regKey, type TmsRecord } from "@/lib/ingest/tms";
import { CHECK_KINDS, findChecks, type Check, type CheckKind } from "./checks";
import { GAP_STATUSES, LINK_STATUSES, MATCHED_STATUSES, matchTms, stationKey, type CompareSettings, type Link, type LinkStatus } from "./tmsMatch";

/** What happened to a pump transaction at the invoice stage. */
export type InvoiceStage = "INVOICED" | "INVOICE_DIFFERS" | "NOT_INVOICED" | "NO_INVOICES" | "EXCLUDED" | "NOT_CHECKED";
export const INVOICE_STAGES: InvoiceStage[] = ["INVOICED", "INVOICE_DIFFERS", "NOT_INVOICED", "NO_INVOICES", "EXCLUDED", "NOT_CHECKED"];
export const INVOICE_STAGE_LABEL: Record<InvoiceStage, string> = {
  INVOICED: "Invoiced, matches",
  INVOICE_DIFFERS: "Invoiced, differs",
  NOT_INVOICED: "Not invoiced",
  NO_INVOICES: "No invoices loaded for the day",
  EXCLUDED: "Excluded (depot rule)",
  NOT_CHECKED: "Not checked (no site)",
};
/** Invoice stages that are gaps to explain. */
export const INVOICE_GAP_STAGES = new Set<InvoiceStage>(["INVOICE_DIFFERS", "NOT_INVOICED", "NOT_CHECKED"]);

export interface TxInvoice {
  stage: InvoiceStage;
  matchKey: string | null;
  invoiceNumber: string | null;
  note: string | null;
}

export interface ComparisonInput {
  period: { from: IsoDate; to: IsoDate };
  tms: TmsRecord[];
  transactions: FuelTransaction[];
  /** CONFIRMED invoices dated in the period */
  invoices: Invoice[];
  reference: ReferenceData;
  validation: ValidationSettings;
  compare: CompareSettings;
  /** siteId -> TMS station names that are that site */
  tmsStations: { siteId: string; names: string[] }[];
  tmsVehicles: Set<string>;
  /** First and last date of the confirmed invoices loaded (all of them, not only this period); null = none.
   * A day outside it has no invoices loaded at all: its pump transactions are "no invoices loaded", not gaps. */
  invoiceCoverage: { from: IsoDate; to: IsoDate } | null;
}

export interface Tally {
  count: number;
  litres: Decimal;
}
const tally = (): Tally => ({ count: 0, litres: ZERO });
const add = (t: Tally, litres: Decimal, n = 1) => {
  t.count += n;
  t.litres = t.litres.plus(litres);
};

export interface DayRow {
  date: IsoDate;
  tms: Tally;
  system: Tally;
  invoicedLitres: Decimal;
  tmsGaps: number;
  /** False when no invoices are loaded for the day (invoice columns do not apply) */
  invoiceCovered: boolean;
  invoiceGaps: number;
}

export interface VehicleRow {
  regKey: string;
  registration: string;
  fleetNumber: string;
  vehicle: string;
  tms: Tally;
  system: Tally;
  difference: Decimal;
  gaps: number;
  statuses: Partial<Record<LinkStatus, number>>;
}

export interface StationRow {
  station: string;
  sites: string[];
  fills: Tally;
  statuses: Partial<Record<LinkStatus, Tally>>;
}

export interface SiteRow {
  siteId: string | null;
  depot: string;
  profileCode: string;
  system: Tally;
  statuses: Partial<Record<LinkStatus, Tally>>;
  invoice: Partial<Record<InvoiceStage, Tally>>;
}

/** Fuel-split category of a pump transaction the TMS links to a subcontractor's diesel order (whatever account
 * it was pumped on). Applies only when a category with this id is configured. */
export const SUBCONTRACTOR_CATEGORY_ID = "SUBCONTRACTORS";

/** Subcontractor diesel orders (TMS order export), per subcontractor. */
export interface SubcontractorRow {
  /** Blank = fills whose order is not in the imported exports */
  name: string;
  /** All order records in the period (fills + open orders); litres = litres dispensed */
  records: Tally;
  statuses: Partial<Record<LinkStatus, Tally>>;
  /** Litres ordered on the open orders */
  openOrderedLitres: Decimal;
}

export interface TxCategory {
  categoryId: string;
  name: string;
  /** The category rule that placed it, or the TMS order that made it a subcontractor fill */
  reason: string;
  /** Subcontractor of the TMS order it is linked to (null when not linked to one) */
  subcontractor: string | null;
}

/** One fuel-split category over the period's pump transactions (rules under Reference data -> Fuel split). */
export interface SplitRow {
  categoryId: string;
  name: string;
  count: number;
  litres: Decimal;
  /** Sum of the pump transaction amounts */
  amount: Decimal;
  /** Litres of those transactions that are invoiced and match */
  invoicedLitres: Decimal;
}

export interface Comparison {
  period: { from: IsoDate; to: IsoDate };
  links: Link[];
  tmsById: Map<string, TmsRecord>;
  txById: Map<string, FuelTransaction>;
  invoiceResult: BatchResult;
  txInvoice: Map<string, TxInvoice>;
  groupByKey: Map<string, MatchResult>;
  /** Fills that cannot be right as recorded (checks.ts), in time order */
  checks: Check[];
  /** TMS / pump record id -> the check it is part of */
  checkOf: Map<string, Check>;
  /** Fuel-split category of every pump transaction in the period, and why */
  txCategory: Map<string, TxCategory>;
  summary: {
    checks: Record<CheckKind, number>;
    tms: Tally;
    /** Of the TMS records: subcontractor diesel orders (fills and open orders) */
    tmsOrders: Tally;
    system: Tally;
    tmsByStatus: Record<LinkStatus, Tally>;
    systemByStatus: Record<LinkStatus, Tally>;
    linksByStatus: Record<LinkStatus, number>;
    stationDiffers: number;
    systemByInvoice: Record<InvoiceStage, Tally>;
    groupsByStatus: Record<MatchStatus, number>;
    /** Invoice groups by what they mean here (UNINVOICED split by whether invoices are loaded for the day) */
    groups: { matched: number; differ: number; notInvoiced: number; noInvoices: number; invoiceOnly: number; gaps: number };
    /** Groups that have an invoice line: what was invoiced against what was dispensed in exactly those groups */
    invoiced: { invoices: number; groups: number; invoicedLitres: Decimal; dispensedLitres: Decimal; amountVariance: Decimal };
  };
  byDay: DayRow[];
  byVehicle: VehicleRow[];
  byStation: StationRow[];
  bySite: SiteRow[];
  fuelSplit: SplitRow[];
  bySubcontractor: SubcontractorRow[];
  integrity: { ok: boolean; failures: string[] };
}

function datesBetween(from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end && out.length < 400) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

const byStatus = <T>(make: () => T) => Object.fromEntries(LINK_STATUSES.map((s) => [s, make()])) as Record<LinkStatus, T>;

export function compare(input: ComparisonInput): Comparison {
  const { period } = input;
  const inPeriod = (d: IsoDate) => d >= period.from && d <= period.to;

  /* ---------------- Stage 2 first: invoice status of every pump transaction ---------------- */
  const invoiceResult = reconcile({ period, transactions: input.transactions, invoices: input.invoices, reference: input.reference, settings: input.validation });
  const txInvoice = new Map<string, TxInvoice>();
  const groupByKey = new Map<string, MatchResult>();
  const cov = input.invoiceCoverage;
  const invoiceCovered = (d: IsoDate) => !!cov && d >= cov.from && d <= cov.to;
  for (const m of invoiceResult.matches) {
    groupByKey.set(m.key, m);
    const stage: InvoiceStage =
      m.status === "MATCHED" ? "INVOICED" : m.status === "UNINVOICED" ? (invoiceCovered(m.businessDate) ? "NOT_INVOICED" : "NO_INVOICES") : "INVOICE_DIFFERS";
    for (const id of m.transactionIds) txInvoice.set(id, { stage, matchKey: m.key, invoiceNumber: m.invoiceNumber, note: m.status === "MATCHED" || m.status === "UNINVOICED" ? null : m.issues.join(", ") });
  }
  for (const e of invoiceResult.excluded) txInvoice.set(e.transactionId, { stage: "EXCLUDED", matchKey: null, invoiceNumber: null, note: e.reason });
  for (const e of invoiceResult.exceptions) {
    if (!e.holdsRecords) continue;
    for (const id of e.transactionIds ?? []) txInvoice.set(id, { stage: "NOT_CHECKED", matchKey: null, invoiceNumber: null, note: e.message });
  }

  /* ---------------- Stage 1: TMS against the pump transactions ---------------- */
  const siteOf = new Map<string, string | null>();
  for (const t of input.transactions) {
    const r = resolveTransaction(t, input.reference);
    siteOf.set(t.id, r.kind === "MAPPED" ? r.siteId : null);
  }
  const stationSites = new Map<string, Set<string>>();
  for (const s of input.tmsStations) for (const n of s.names) {
    const k = stationKey(n);
    if (!k) continue;
    if (!stationSites.has(k)) stationSites.set(k, new Set());
    stationSites.get(k)!.add(s.siteId);
  }
  const stage1 = matchTms({ period, tms: input.tms, transactions: input.transactions, siteOf, stationSites, tmsVehicles: input.tmsVehicles, settings: input.compare });
  const links = stage1.links;
  const tmsById = new Map(input.tms.map((t) => [t.id, t]));
  const txById = new Map(input.transactions.map((t) => [t.id, t]));
  const linkOfTms = new Map<string, Link>();
  const linkOfTx = new Map<string, Link>();
  for (const l of links) {
    for (const id of l.tmsIds) linkOfTms.set(id, l);
    for (const id of l.systemIds) linkOfTx.set(id, l);
  }

  /* ---------------- Checks ---------------- */
  const checks = findChecks({
    period, tms: input.tms, transactions: input.transactions, links, stationSites, siteOf,
    placesApartMinutes: input.compare.placesApartMinutes ?? 60, litreTolerance: input.compare.litreTolerance,
  });
  const checkOf = new Map<string, Check>();
  for (const ch of checks) for (const id of [...ch.tmsIds, ...ch.systemIds]) if (!checkOf.has(id)) checkOf.set(id, ch);
  const checkCounts = Object.fromEntries(CHECK_KINDS.map((k) => [k, checks.filter((x) => x.kind === k).length])) as Record<CheckKind, number>;

  const tmsIn = input.tms.filter((t) => inPeriod(t.date));
  const txIn = input.transactions.filter((t) => inPeriod(t.businessDate));

  /* ---------------- Summary ---------------- */
  const tmsByStatus = byStatus(tally);
  const systemByStatus = byStatus(tally);
  const linksByStatus = byStatus(() => 0);
  for (const l of links) linksByStatus[l.status]++;
  const tmsTotal = tally();
  const tmsOrders = tally();
  for (const t of tmsIn) {
    add(tmsTotal, t.litres);
    if (t.kind === "SUBCONTRACTOR") add(tmsOrders, t.litres);
    add(tmsByStatus[linkOfTms.get(t.id)!.status], t.litres);
  }
  const systemTotal = tally();
  const systemByInvoice = Object.fromEntries(INVOICE_STAGES.map((s) => [s, tally()])) as Record<InvoiceStage, Tally>;
  for (const t of txIn) {
    add(systemTotal, t.litres);
    add(systemByStatus[linkOfTx.get(t.id)!.status], t.litres);
    add(systemByInvoice[txInvoice.get(t.id)?.stage ?? "NOT_CHECKED"], t.litres);
  }
  const groupsByStatus = { MATCHED: 0, PRICE_VARIANCE: 0, QTY_VARIANCE: 0, AMOUNT_VARIANCE: 0, UNINVOICED: 0, NO_TRANSACTIONS: 0 } as Record<MatchStatus, number>;
  for (const m of invoiceResult.matches) groupsByStatus[m.status]++;
  const noInvoices = invoiceResult.matches.filter((m) => m.status === "UNINVOICED" && !invoiceCovered(m.businessDate)).length;
  const groups = {
    matched: groupsByStatus.MATCHED,
    differ: groupsByStatus.QTY_VARIANCE + groupsByStatus.PRICE_VARIANCE + groupsByStatus.AMOUNT_VARIANCE,
    notInvoiced: groupsByStatus.UNINVOICED - noInvoices,
    noInvoices,
    invoiceOnly: groupsByStatus.NO_TRANSACTIONS,
    gaps: 0,
  };
  groups.gaps = groups.differ + groups.notInvoiced + groups.invoiceOnly;
  const withInvoice = invoiceResult.matches.filter((m) => m.invoiceQuantity !== null);
  const invoiced = {
    invoices: new Set(withInvoice.map((m) => m.invoiceId)).size,
    groups: withInvoice.length,
    invoicedLitres: sum(withInvoice.map((m) => m.invoiceQuantity!)),
    dispensedLitres: sum(withInvoice.map((m) => m.transactionLitres)),
    amountVariance: sum(withInvoice.map((m) => m.amountVariance ?? ZERO)),
  };

  /* ---------------- By day ---------------- */
  const days = new Map<IsoDate, DayRow>(
    datesBetween(period.from, period.to).map((d) => [d, { date: d, tms: tally(), system: tally(), invoicedLitres: ZERO, tmsGaps: 0, invoiceCovered: invoiceCovered(d), invoiceGaps: 0 }]),
  );
  for (const t of tmsIn) {
    const d = days.get(t.date)!;
    add(d.tms, t.litres);
  }
  for (const t of txIn) {
    const d = days.get(t.businessDate)!;
    add(d.system, t.litres);
  }
  for (const l of links) if (GAP_STATUSES.has(l.status)) days.get(l.date)!.tmsGaps++;
  for (const m of invoiceResult.matches) {
    const d = days.get(m.businessDate);
    if (!d) continue;
    d.invoicedLitres = d.invoicedLitres.plus(m.invoiceQuantity ?? ZERO);
    if (m.status !== "MATCHED" && d.invoiceCovered) d.invoiceGaps++;
  }

  /* ---------------- By vehicle ---------------- */
  const vehicles = new Map<string, VehicleRow>();
  const veh = (k: string) => {
    if (!vehicles.has(k)) vehicles.set(k, { regKey: k, registration: "", fleetNumber: "", vehicle: "", tms: tally(), system: tally(), difference: ZERO, gaps: 0, statuses: {} });
    return vehicles.get(k)!;
  };
  for (const t of tmsIn) {
    const v = veh(t.regKey);
    add(v.tms, t.litres);
    v.registration ||= t.registration;
    v.fleetNumber ||= t.fleetNumber;
    v.vehicle ||= t.order?.subcontractor ?? "";
  }
  for (const t of txIn) {
    const v = veh(regKey(t.registration));
    add(v.system, t.litres);
    v.registration ||= t.registration;
    v.vehicle ||= t.vehicle;
  }
  for (const l of links) {
    const v = veh(l.regKey);
    v.statuses[l.status] = (v.statuses[l.status] ?? 0) + 1;
    if (GAP_STATUSES.has(l.status)) v.gaps++;
  }
  for (const v of vehicles.values()) v.difference = v.system.litres.minus(v.tms.litres);
  const byVehicle = [...vehicles.values()].sort((a, b) => b.gaps - a.gaps || b.difference.abs().cmp(a.difference.abs()) || (a.regKey < b.regKey ? -1 : 1));

  /* ---------------- By TMS station / by FMS-RPS depot ---------------- */
  const stations = new Map<string, StationRow>();
  for (const t of tmsIn) {
    if (t.kind === "SUBCONTRACTOR") continue; // orders have their own table (bySubcontractor)
    const k = stationKey(t.station);
    if (!stations.has(k)) stations.set(k, { station: t.station, sites: [...(stationSites.get(k) ?? [])].sort(), fills: tally(), statuses: {} });
    const row = stations.get(k)!;
    add(row.fills, t.litres);
    const s = linkOfTms.get(t.id)!.status;
    add((row.statuses[s] ??= tally()), t.litres);
  }
  const byStation = [...stations.values()].sort((a, b) => b.fills.count - a.fills.count || (a.station < b.station ? -1 : 1));

  const sites = new Map<string, SiteRow>();
  for (const t of txIn) {
    const k = `${t.profileCode}|${t.depot}`;
    if (!sites.has(k)) sites.set(k, { siteId: siteOf.get(t.id) ?? null, depot: t.depot, profileCode: t.profileCode, system: tally(), statuses: {}, invoice: {} });
    const row = sites.get(k)!;
    add(row.system, t.litres);
    add((row.statuses[linkOfTx.get(t.id)!.status] ??= tally()), t.litres);
    add((row.invoice[txInvoice.get(t.id)?.stage ?? "NOT_CHECKED"] ??= tally()), t.litres);
  }
  const bySite = [...sites.values()].sort((a, b) => b.system.count - a.system.count || (a.depot < b.depot ? -1 : 1));

  /* ---------------- Subcontractor orders ---------------- */
  const subs = new Map<string, SubcontractorRow>();
  for (const t of tmsIn) {
    if (t.kind !== "SUBCONTRACTOR") continue;
    const name = t.order?.subcontractor.trim() ?? "";
    const k = name.toUpperCase();
    if (!subs.has(k)) subs.set(k, { name, records: tally(), statuses: {}, openOrderedLitres: ZERO });
    const row = subs.get(k)!;
    add(row.records, t.litres);
    const st = linkOfTms.get(t.id)!.status;
    add((row.statuses[st] ??= tally()), t.litres);
    if (st === "ORDER_OPEN") row.openOrderedLitres = row.openOrderedLitres.plus(t.order?.orderedLitres ?? ZERO);
  }
  const bySubcontractor = [...subs.values()].sort((a, b) => (a.name === "" ? 1 : b.name === "" ? -1 : b.records.litres.cmp(a.records.litres) || (a.name < b.name ? -1 : 1)));

  /* ---------------- Fuel split ---------------- */
  // A pump transaction the TMS links to a subcontractor's order is a subcontractor fill, whatever account it was
  // pumped on (subcontractors fill on our Combined account too). Everything else goes by the category rules.
  const subCategory = input.reference.categories.some((c) => c.id === SUBCONTRACTOR_CATEGORY_ID);
  const subcontractorTx = new Set<string>();
  if (subCategory) for (const l of links) if (l.systemIds.length && l.tmsIds.some((id) => isSubcontractor(tmsById.get(id)!.order))) for (const id of l.systemIds) subcontractorTx.add(id);
  // Every pump transaction of the period in exactly one category; no rule = Uncategorised (never a default).
  const splitIds = [...input.reference.categories.map((c) => c.id), UNCATEGORISED];
  const split = new Map<string, SplitRow>(
    splitIds.map((id) => [id, { categoryId: id, name: input.reference.categories.find((c) => c.id === id)?.name ?? UNCATEGORISED_NAME, count: 0, litres: ZERO, amount: ZERO, invoicedLitres: ZERO }]),
  );
  const txCategory = new Map<string, TxCategory>();
  const ruleText = (id: string | null) => {
    const r = input.reference.categoryRules.find((x) => x.id === id);
    return r ? `${r.field} ${r.operator} "${r.value}"` : "no rule matches";
  };
  for (const t of txIn) {
    const viaOrder = subcontractorTx.has(t.id);
    const cat = viaOrder ? null : categorize(t, input.reference);
    const r = split.get(viaOrder ? SUBCONTRACTOR_CATEGORY_ID : cat!.categoryId) ?? split.get(UNCATEGORISED)!;
    const order = viaOrder ? linkOfTx.get(t.id)!.tmsIds.map((id) => tmsById.get(id)!.order).find((o) => isSubcontractor(o)) : null;
    txCategory.set(t.id, { categoryId: r.categoryId, name: r.name, reason: viaOrder ? `TMS order ${order?.number ?? ""} (${order?.subcontractor ?? ""})` : ruleText(cat!.ruleId), subcontractor: order?.subcontractor ?? null });
    r.count++;
    r.litres = r.litres.plus(t.litres);
    r.amount = r.amount.plus(t.amount);
    if (txInvoice.get(t.id)?.stage === "INVOICED") r.invoicedLitres = r.invoicedLitres.plus(t.litres);
  }
  const fuelSplit = [...split.values()].filter((r) => r.count > 0 || r.categoryId !== UNCATEGORISED);

  const failures = [...stage1.integrity.failures, ...invoiceResult.integrity.failures.map((f) => `Invoice stage: ${f}`)];
  if (fuelSplit.reduce((n, r) => n + r.count, 0) !== txIn.length || !sum(fuelSplit.map((r) => r.litres)).eq(systemTotal.litres)) failures.push("Fuel split does not add up to the pump transactions of the period");
  const sumT = (m: Record<string, Tally>) => sum(Object.values(m).map((x) => x.litres));
  if (!sumT(tmsByStatus).eq(tmsTotal.litres)) failures.push("TMS litres by status do not add up to the TMS total");
  if (!sumT(systemByStatus).eq(systemTotal.litres)) failures.push("FMS/RPS litres by status do not add up to the FMS/RPS total");
  if (!sumT(systemByInvoice).eq(systemTotal.litres)) failures.push("FMS/RPS litres by invoice stage do not add up to the FMS/RPS total");
  if (txCategory.size !== txIn.length) failures.push("Not every FMS/RPS transaction of the period has a fuel-split category");
  const missingInvoiceStage = txIn.filter((t) => !txInvoice.has(t.id)).length;
  if (missingInvoiceStage) failures.push(`${missingInvoiceStage} FMS/RPS transaction(s) have no invoice-stage result`);

  return {
    period,
    links,
    tmsById,
    txById,
    invoiceResult,
    txInvoice,
    groupByKey,
    checks,
    checkOf,
    txCategory,
    summary: {
      checks: checkCounts,
      tms: tmsTotal,
      tmsOrders,
      system: systemTotal,
      tmsByStatus,
      systemByStatus,
      linksByStatus,
      stationDiffers: links.filter((l) => l.flags.includes("STATION_DIFFERS")).length,
      systemByInvoice,
      groupsByStatus,
      groups,
      invoiced,
    },
    byDay: [...days.values()],
    byVehicle,
    byStation,
    bySite,
    fuelSplit,
    bySubcontractor,
    integrity: { ok: failures.length === 0, failures },
  };
}

export { MATCHED_STATUSES, GAP_STATUSES };
