import "server-only";
import ExcelJS from "exceljs";
import { Decimal, sum, ZERO } from "@/lib/money";
import { GAP_STATUSES, LINK_FLAG_TEXT, LINK_LABEL, LINK_STATUSES, MATCHED_STATUSES, type Link } from "@/lib/compare/tmsMatch";
import { CHECK_KINDS, CHECK_LABEL } from "@/lib/compare/checks";
import { checkConclusion, checkHeadline, hm } from "@/lib/compare/checkText";
import { INVOICE_GAP_STAGES, INVOICE_STAGES, INVOICE_STAGE_LABEL, SUBCONTRACTOR_CATEGORY_ID } from "@/lib/compare/pipeline";
import type { BatchException, ExceptionCode, MatchResult, MatchStatus } from "@/lib/reconcile/engine";
import type { FuelTransaction } from "@/lib/domain/types";
import { isSubcontractor, regKey } from "@/lib/ingest/tms";
import { REPORTS, type ReportKind } from "@/lib/reports/catalogue";
import type { LoadedComparison } from "../compare";
import { header, LITRES, MONEY2, n } from "./excelFormat";

const FILL = { green: "FFDFF5E3", red: "FFFDE2E1", amber: "FFFFF1D6", gray: "FFF1F3F5" } as const;
const RED_TEXT = { color: { argb: "FFB42318" }, bold: true } as const;
const fill = (row: ExcelJS.Row, argb: string) => {
  row.eachCell({ includeEmpty: true }, (cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
  });
};
const j = (v: string[]) => v.join(" + ");
const uniq = (v: string[]) => [...new Set(v)];
const ts = (s: string) => s.replace("T", " ").slice(0, 16);

export const GROUP_LABEL: Record<MatchStatus, string> = {
  MATCHED: "Matched",
  QTY_VARIANCE: "Litres differ",
  PRICE_VARIANCE: "Price differs",
  AMOUNT_VARIANCE: "Amount differs",
  UNINVOICED: "Not invoiced",
  NO_TRANSACTIONS: "Invoice, no pump records",
};
const EXCEPTION_LABEL: Record<ExceptionCode, string> = {
  UNMAPPED_TRANSACTION: "Depot not mapped to a site",
  DUPLICATE_TRANSACTION: "Transaction supplied twice",
  ROW_AMOUNT_MISMATCH: "Row amount ≠ litres × price",
  REVERSAL: "Reversal / zero litres",
  INVOICE_UNRESOLVED: "Invoice not identified",
  DUPLICATE_INVOICE: "Invoice supplied twice",
  DUPLICATE_INVOICE_CONFLICT: "Invoice versions differ",
  INVOICE_COPY_ONLY: "Invoice copy only",
  INVOICE_ARITHMETIC: "Invoice arithmetic wrong",
  INVOICE_DATE_MISMATCH: "Invoice date ≠ reference date",
  CONTRACT_PRICE_MISMATCH: "Price ≠ contract price",
  NO_CONTRACT_PRICE: "No contract price",
  UNCATEGORISED_TRANSACTION: "No fuel-split category",
  INVOICE_NOT_CROSS_CHECKED: "AI check did not agree",
};
const INVOICE_CODES = new Set<ExceptionCode>(["INVOICE_UNRESOLVED", "DUPLICATE_INVOICE", "DUPLICATE_INVOICE_CONFLICT", "INVOICE_COPY_ONLY", "INVOICE_ARITHMETIC", "INVOICE_DATE_MISMATCH", "CONTRACT_PRICE_MISMATCH", "INVOICE_NOT_CROSS_CHECKED", "UNMAPPED_TRANSACTION"]);

export interface ReportMeta {
  generatedBy: string;
  generatedAt?: Date;
}

/** Subcontractor name on a pump record: "AUTOFORCE SUB - LOVE INVESTMENTS" -> "LOVE INVESTMENTS"; RPS unit as is. */
export const subcontractorFromPump = (t: FuelTransaction): string => t.vehicle.replace(/^\s*(AUTOFORCE|AF)\s*(SUB|PE)?\s*-\s*/i, "").trim() || t.registration;

/* =============================================================================================== */

class Report {
  readonly wb = new ExcelJS.Workbook();
  readonly c: LoadedComparison["c"];
  constructor(readonly data: LoadedComparison, readonly kind: ReportKind, readonly meta: ReportMeta) {
    this.c = data.c;
    this.wb.creator = "JBM Fuel Validator";
    this.wb.created = meta.generatedAt ?? new Date();
  }

  private covered = (d: string) => !!this.data.invoiceCoverage && d >= this.data.invoiceCoverage.from && d <= this.data.invoiceCoverage.to;
  private site = (id: string | null) => (id ? (this.data.siteName.get(id) ?? id) : "not mapped");
  private account = (id: string) => this.data.accountName.get(id) ?? id;
  private invoiceNo = (id: string | undefined) => this.data.invoices.find((i) => i.id === id)?.number ?? "";

  /* ---------------- Title block (first sheet of every report) ---------------- */
  private title(ws: ExcelJS.Worksheet) {
    const { c, data } = this;
    ws.addRow([REPORTS[this.kind].title]).font = { bold: true, size: 14 };
    ws.addRow([`Period ${c.period.from} to ${c.period.to}`]).font = { bold: true };
    if (data.shortenedBy.length) ws.addRow([`Asked for ${data.requested.from} to ${data.requested.to}; compared ${c.period.from} to ${c.period.to} (${data.shortenedBy.join(", ")})`]);
    const at = (this.meta.generatedAt ?? new Date()).toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg" });
    ws.addRow([`Generated ${at} by ${this.meta.generatedBy}`]);
    if (c.integrity.ok) ws.addRow(["Self-check passed: every TMS fill and FMS/RPS transaction of the period is in exactly one line; all totals tie."]).font = { color: { argb: "FF1E7B34" } };
    else ws.addRow([`SELF-CHECK FAILED, do not rely on these figures: ${c.integrity.failures.join(" ")}`]).font = RED_TEXT;
    if (data.pendingInvoices) ws.addRow([`${data.pendingInvoices} invoice(s) in the period await review and are not included`]).font = RED_TEXT;
    if (data.newSites.length) ws.addRow([`${data.newSites.length} new site(s) not set up yet: ${data.newSites.map((s) => s.name).join(", ")}`]).font = RED_TEXT;
    ws.addRow([]);
  }

  private kv(ws: ExcelJS.Worksheet) {
    const head = (cells: string[]) => {
      ws.addRow(cells).font = { bold: true };
    };
    const row = (label: string, cells: (number | string | null)[], opts: { red?: boolean; fmt?: Record<number, string>; bold?: boolean } = {}) => {
      const r = ws.addRow([label, ...cells]);
      for (const [i, f] of Object.entries(opts.fmt ?? { 3: LITRES, 5: LITRES })) r.getCell(Number(i)).numFmt = f;
      if (opts.red) r.getCell(1).font = RED_TEXT;
      if (opts.bold) r.font = { bold: true };
      return r;
    };
    return { head, row };
  }

  /* ================================ Summary sheets ================================ */

  summaryFull() {
    const { c } = this;
    const s = c.summary;
    const ws = this.wb.addWorksheet("Summary");
    ws.columns = [{ width: 46 }, { width: 12 }, { width: 16 }, { width: 12 }, { width: 16 }];
    this.title(ws);
    const { head, row } = this.kv(ws);
    const tl = (t: { count: number; litres: Decimal }) => [t.count, n(t.litres)];
    head(["Step 1: TMS ↔ FMS / RPS", "TMS", "Litres", "FMS / RPS", "Litres"]);
    row("TMS fills", [s.tms.count - s.tmsOrders.count, n(s.tms.litres.minus(s.tmsOrders.litres))]);
    row("TMS subcontractor orders", [s.tmsOrders.count, n(s.tmsOrders.litres)]);
    for (const st of LINK_STATUSES) row(LINK_LABEL[st], [...tl(s.tmsByStatus[st]), ...tl(s.systemByStatus[st])], { red: GAP_STATUSES.has(st) && s.linksByStatus[st] > 0 });
    row("Total", [...tl(s.tms), ...tl(s.system)], { bold: true });
    ws.addRow([]);
    head(["Checks (fills that cannot be right as recorded)", "Count"]);
    for (const k of CHECK_KINDS) ws.addRow([CHECK_LABEL[k], s.checks[k]]);
    ws.addRow([`Matched at another station than the TMS shows: ${s.stationDiffers}`]);
    ws.addRow([]);
    head(["Step 2: FMS / RPS ↔ invoices", "FMS / RPS", "Litres"]);
    for (const st of INVOICE_STAGES) row(INVOICE_STAGE_LABEL[st], tl(s.systemByInvoice[st]), { red: INVOICE_GAP_STAGES.has(st) && s.systemByInvoice[st].count > 0 });
    row("Total", tl(s.system), { bold: true });
    ws.addRow([]);
    this.groupBlock(ws);
    ws.addRow([]);
    this.invoicedBlock(ws);
    ws.addRow([]);
    head(["Fuel split", "Transactions", "Litres", "Amount"]);
    for (const r of c.fuelSplit) row(r.name, [r.count, n(r.litres), n(r.amount)], { red: r.categoryId === "UNCATEGORISED" && r.count > 0, fmt: { 3: LITRES, 4: MONEY2 } });
    row("Total", [c.fuelSplit.reduce((a, r) => a + r.count, 0), n(sum(c.fuelSplit.map((r) => r.litres))), n(sum(c.fuelSplit.map((r) => r.amount)))], { bold: true, fmt: { 3: LITRES, 4: MONEY2 } });
  }

  private groupBlock(ws: ExcelJS.Worksheet) {
    const g = this.c.summary.groups;
    const { head, row } = this.kv(ws);
    head(["Invoice groups (day / site / account / price)", "Groups"]);
    row("Matched", [g.matched]);
    row("Invoiced, differs", [g.differ], { red: g.differ > 0 });
    row("Not invoiced", [g.notInvoiced], { red: g.notInvoiced > 0 });
    row("No invoices loaded for the day", [g.noInvoices]);
    row("Invoice, no pump records", [g.invoiceOnly], { red: g.invoiceOnly > 0 });
  }

  private invoicedBlock(ws: ExcelJS.Worksheet) {
    const s = this.c.summary;
    const { head, row } = this.kv(ws);
    if (!s.invoiced.groups) {
      ws.addRow(["No confirmed invoices in this period."]);
      return;
    }
    head(["Invoiced groups only", "Groups", "Litres"]);
    row("Invoiced", [s.invoiced.groups, n(s.invoiced.invoicedLitres)], { fmt: { 3: LITRES } });
    row("Dispensed", [s.invoiced.groups, n(s.invoiced.dispensedLitres)], { fmt: { 3: LITRES } });
    row("Invoiced − dispensed", [null, n(s.invoiced.invoicedLitres.minus(s.invoiced.dispensedLitres))], { fmt: { 3: LITRES } });
    row("Invoiced − expected amount (excl. VAT)", [null, n(s.invoiced.amountVariance)], { fmt: { 3: MONEY2 } });
  }

  summaryGaps() {
    const { c } = this;
    const s = c.summary;
    const ws = this.wb.addWorksheet("Summary");
    ws.columns = [{ width: 46 }, { width: 12 }, { width: 16 }, { width: 12 }, { width: 16 }];
    this.title(ws);
    const { head, row } = this.kv(ws);
    head(["Gaps", "Lines", "TMS litres", "", "Pump litres"]);
    for (const st of GAP_STATUSES) row(LINK_LABEL[st], [s.linksByStatus[st], n(s.tmsByStatus[st].litres), null, n(s.systemByStatus[st].litres)], { red: s.linksByStatus[st] > 0 });
    ws.addRow([]);
    head(["Checks", "Count"]);
    for (const k of CHECK_KINDS) ws.addRow([CHECK_LABEL[k], s.checks[k]]);
    ws.addRow([]);
    this.groupBlock(ws);
    ws.addRow([]);
    head(["Exceptions", "Count"]);
    for (const sev of ["ERROR", "WARNING"] as const) ws.addRow([sev === "ERROR" ? "Errors" : "Warnings", c.invoiceResult.exceptions.filter((e) => e.severity === sev).length]);
  }

  summaryInvoices() {
    const ws = this.wb.addWorksheet("Summary");
    ws.columns = [{ width: 46 }, { width: 12 }, { width: 16 }, { width: 12 }, { width: 16 }];
    this.title(ws);
    const { head, row } = this.kv(ws);
    const s = this.c.summary;
    this.invoicedBlock(ws);
    ws.addRow([]);
    this.groupBlock(ws);
    ws.addRow([]);
    head(["FMS / RPS transactions", "Count", "Litres"]);
    for (const st of INVOICE_STAGES) row(INVOICE_STAGE_LABEL[st], [s.systemByInvoice[st].count, n(s.systemByInvoice[st].litres)], { red: INVOICE_GAP_STAGES.has(st) && s.systemByInvoice[st].count > 0 });
    row("Total", [s.system.count, n(s.system.litres)], { bold: true });
    if (this.data.invoiceCoverage) ws.addRow([`Confirmed invoices loaded: ${this.data.invoiceCoverage.from} to ${this.data.invoiceCoverage.to}`]);
  }

  summarySplit() {
    const { c } = this;
    const ws = this.wb.addWorksheet("Summary");
    ws.columns = [{ width: 30 }, { width: 13 }, { width: 16 }, { width: 18 }, { width: 18 }];
    this.title(ws);
    const { head, row } = this.kv(ws);
    head(["Category", "Transactions", "Litres", "Pump amount", "Litres invoiced, matching"]);
    const f = { 3: LITRES, 4: MONEY2, 5: LITRES };
    for (const r of c.fuelSplit) row(r.name, [r.count, n(r.litres), n(r.amount), n(r.invoicedLitres)], { red: r.categoryId === "UNCATEGORISED" && r.count > 0, fmt: f });
    row("Total", [c.fuelSplit.reduce((a, r) => a + r.count, 0), n(sum(c.fuelSplit.map((r) => r.litres))), n(sum(c.fuelSplit.map((r) => r.amount))), n(sum(c.fuelSplit.map((r) => r.invoicedLitres)))], { bold: true, fmt: f });
    ws.addRow([]);
    ws.addRow(["Pump transactions the TMS links to a subcontractor's diesel order count as Subcontractors, whatever account they were pumped on."]);
  }

  summarySubcontractors() {
    const ws = this.wb.addWorksheet("Summary");
    ws.columns = [{ width: 40 }, { width: 10 }, { width: 14 }, { width: 16 }, { width: 14 }, { width: 14 }];
    this.title(ws);
    const { head, row } = this.kv(ws);
    head(["Subcontractor", "Fills", "Litres", "Pump amount", "Linked to TMS order", "Not linked"]);
    const f = { 3: LITRES, 4: MONEY2 };
    const by = this.subcontractorFuel();
    for (const [name, rows] of by) {
      const linked = rows.filter((r) => r.cat.subcontractor).length;
      row(name, [rows.length, n(sum(rows.map((r) => r.t.litres))), n(sum(rows.map((r) => r.t.amount))), linked, rows.length - linked], { fmt: f });
    }
    const all = [...by.values()].flat();
    row("Total", [all.length, n(sum(all.map((r) => r.t.litres))), n(sum(all.map((r) => r.t.amount))), all.filter((r) => r.cat.subcontractor).length, all.filter((r) => !r.cat.subcontractor).length], { bold: true, fmt: f });
    ws.addRow([]);
    const open = this.c.links.filter((l) => l.status === "ORDER_OPEN");
    ws.addRow([`Orders not filled: ${open.length} (${sum(open.map((l) => this.c.tmsById.get(l.tmsIds[0]!)!.order?.orderedLitres ?? ZERO)).toFixed(0)} L ordered)`]);
  }

  summaryVehicles() {
    const { c } = this;
    const ws = this.wb.addWorksheet("Summary");
    ws.columns = [{ width: 40 }, { width: 12 }, { width: 16 }, { width: 12 }, { width: 16 }];
    this.title(ws);
    const { head, row } = this.kv(ws);
    head(["", "Vehicles", "TMS litres", "", "Pump litres"]);
    row("All vehicles", [c.byVehicle.length, n(sum(c.byVehicle.map((v) => v.tms.litres))), null, n(sum(c.byVehicle.map((v) => v.system.litres)))]);
    const gaps = c.byVehicle.filter((v) => v.gaps);
    row("With gaps", [gaps.length, n(sum(gaps.map((v) => v.tms.litres))), null, n(sum(gaps.map((v) => v.system.litres)))], { red: gaps.length > 0 });
    const ck = new Set(c.checks.map((x) => x.regKey));
    row("With checks", [ck.size, null, null, null]);
  }

  /* ================================ Data / sources ================================ */

  sources() {
    const { c, data } = this;
    const ws = this.wb.addWorksheet("Data");
    ws.columns = [{ width: 40 }, { width: 14 }, { width: 14 }, { width: 12 }, { width: 16 }];
    const { head, row } = this.kv(ws);
    head(["Source", "From", "To"]);
    for (const x of data.coverage) ws.addRow([x.source, x.from ?? "none", x.to ?? "none"]);
    ws.addRow([]);
    head(["In the compared period", "", "", "Records", "Litres"]);
    const tIn = [...c.tmsById.values()].filter((t) => t.date >= c.period.from && t.date <= c.period.to);
    const sIn = [...c.txById.values()].filter((t) => t.businessDate >= c.period.from && t.businessDate <= c.period.to);
    row("TMS fills", [null, null, tIn.filter((t) => t.kind === "FLEET").length, n(sum(tIn.filter((t) => t.kind === "FLEET").map((t) => t.litres)))], { fmt: { 5: LITRES } });
    row("TMS subcontractor orders", [null, null, tIn.filter((t) => t.kind !== "FLEET").length, n(sum(tIn.filter((t) => t.kind !== "FLEET").map((t) => t.litres)))], { fmt: { 5: LITRES } });
    for (const p of uniq(sIn.map((t) => t.profileCode)).sort()) {
      const xs = sIn.filter((t) => t.profileCode === p);
      row(`${p} transactions`, [null, null, xs.length, n(sum(xs.map((t) => t.litres)))], { fmt: { 5: LITRES } });
    }
    row("Confirmed invoices", [null, null, data.invoices.length, n(sum(data.invoices.flatMap((i) => i.lines.map((l) => l.quantity))))], { fmt: { 5: LITRES } });
    if (data.pendingInvoices) row("Invoices awaiting review (not included)", [null, null, data.pendingInvoices, null], { red: true });
    ws.addRow([]);
    head(["Settings used", "Value"]);
    const cs = data.settings.compare;
    const vs = data.settings.validation;
    ws.addRow(["TMS ↔ pump litre tolerance", `${cs.litreTolerance.toFixed()} L`]);
    ws.addRow(["TMS ↔ pump date window", `${cs.dateWindowDays} day(s)`]);
    ws.addRow(["Split fill: max records", cs.maxSplitParts]);
    ws.addRow(["Places-apart check", `${cs.placesApartMinutes ?? 60} min`]);
    ws.addRow(["Invoice litre tolerance", `${vs.litreTolerance.toFixed()} L`]);
    ws.addRow(["Invoice amount tolerance", `R${vs.amountTolerance.toFixed()}`]);
    ws.addRow([]);
    head(["Self-check"]);
    if (c.integrity.ok) {
      for (const line of [
        "Every TMS fill and order in the period is in exactly one comparison line",
        "Every FMS/RPS transaction in the period is in exactly one comparison line, one invoice result and one fuel-split category",
        "Every confirmed invoice line in the period is in exactly one invoice group or exception",
        "Litres by status, by invoice result and by category add up to the period totals",
      ])
        ws.addRow([`✓ ${line}`]);
    } else for (const f of c.integrity.failures) ws.addRow([`✗ ${f}`]).font = RED_TEXT;
  }

  /* ================================ Exceptions ================================ */

  exceptions(filter: (e: BatchException) => boolean = () => true) {
    const { c } = this;
    const ws = this.wb.addWorksheet("Exceptions");
    header(ws, [
      { header: "Severity", key: "sev", width: 10 }, { header: "Exception", key: "code", width: 28 }, { header: "Invoice #", key: "inv", width: 14 },
      { header: "Pump records", key: "cnt", width: 10 }, { header: "Litres", key: "l", width: 12, fmt: LITRES }, { header: "Counted?", key: "held", width: 22 }, { header: "Details", key: "msg", width: 120 },
    ]);
    const rows = c.invoiceResult.exceptions.filter(filter);
    for (const e of rows) {
      const tx = (e.transactionIds ?? []).map((id) => c.txById.get(id)).filter((t): t is FuelTransaction => !!t);
      const r = ws.addRow({
        sev: e.severity, code: EXCEPTION_LABEL[e.code], inv: this.invoiceNo(e.invoiceId), cnt: tx.length || null, l: tx.length ? n(sum(tx.map((t) => t.litres))) : null,
        held: e.holdsRecords ? "Not counted until fixed" : "", msg: e.message,
      });
      if (e.severity === "ERROR") fill(r, FILL.red);
      else if (e.severity === "WARNING") fill(r, FILL.amber);
    }
    if (!rows.length) ws.addRow({ sev: "None" });
  }

  /* ================================ Day by day / checks ================================ */

  dayByDay() {
    const dd = this.wb.addWorksheet("Day by day");
    header(dd, [
      { header: "Date", key: "date", width: 12 },
      { header: "TMS fills", key: "tf", width: 10 }, { header: "TMS litres", key: "tl", width: 14, fmt: LITRES },
      { header: "Pump txns", key: "sf", width: 11 }, { header: "Pump litres", key: "sl", width: 14, fmt: LITRES },
      { header: "Pump − TMS", key: "diff", width: 13, fmt: LITRES }, { header: "Gaps", key: "tg", width: 8 }, { header: "Checks", key: "ck", width: 8 },
      { header: "Invoiced litres", key: "il", width: 14, fmt: LITRES }, { header: "Invoice gaps", key: "ig", width: 12 },
    ]);
    for (const d of this.c.byDay) {
      const checks = this.c.checks.filter((x) => x.date === d.date).length;
      const r = dd.addRow({
        date: d.date, tf: d.tms.count, tl: n(d.tms.litres), sf: d.system.count, sl: n(d.system.litres), diff: n(d.system.litres.minus(d.tms.litres)), tg: d.tmsGaps, ck: checks || null,
        il: d.invoiceCovered ? n(d.invoicedLitres) : "no invoices", ig: d.invoiceCovered ? d.invoiceGaps : null,
      });
      if (d.tmsGaps || d.invoiceGaps) fill(r, FILL.amber);
    }
  }

  checks() {
    const { c } = this;
    const ck = this.wb.addWorksheet("Checks");
    header(ck, [
      { header: "Check", key: "kind", width: 26 }, { header: "Registration", key: "reg", width: 13 }, { header: "Date", key: "date", width: 11 },
      { header: "From", key: "from", width: 7 }, { header: "To", key: "to", width: 7 }, { header: "What", key: "what", width: 48 },
      { header: "TMS", key: "tms", width: 60 }, { header: "Pump", key: "pump", width: 60 },
      { header: "TMS fills with no pump record", key: "un", width: 12 }, { header: "Their litres", key: "unl", width: 12, fmt: LITRES },
      { header: "Finding", key: "finding", width: 60 },
    ]);
    for (const ch of c.checks) {
      const tmsIds = ch.kind === "PUMP_PLACES_APART" ? ch.contextIds : ch.tmsIds;
      const pumpIds = ch.kind === "PUMP_PLACES_APART" ? ch.systemIds : ch.contextIds;
      const r = ck.addRow({
        kind: CHECK_LABEL[ch.kind], reg: ch.registration, date: ch.date, from: hm(ch.from), to: hm(ch.to), what: checkHeadline(ch, c),
        tms: tmsIds.map((id) => { const t = c.tmsById.get(id)!; return `${t.hasTime ? hm(t.dateTime) : t.date} ${t.station} ${t.litres.toFixed(2)} L`; }).join("; "),
        pump: pumpIds.map((id) => { const t = c.txById.get(id)!; return `${hm(t.timestamp)} ${t.depot} ${t.litres.toFixed(2)} L`; }).join("; "),
        un: ch.unsupported.count || null, unl: ch.unsupported.count ? n(ch.unsupported.litres) : null, finding: checkConclusion(ch),
      });
      r.alignment = { vertical: "top", wrapText: true };
      if (ch.unsupported.count) fill(r, FILL.amber);
    }
    if (!c.checks.length) ck.addRow({ kind: "No checks in this period" });
  }

  /* ================================ Comparison lines ================================ */

  lines(name: string, links: Link[]) {
    const { c } = this;
    const sh = this.wb.addWorksheet(name);
    header(sh, [
      { header: "Result", key: "status", width: 24 }, { header: "Gap?", key: "gap", width: 7 }, { header: "Station differs", key: "station", width: 9 },
      { header: "Date", key: "date", width: 11 }, { header: "Registration", key: "reg", width: 13 }, { header: "Fleet # / vehicle", key: "fleet", width: 26 },
      { header: "TMS date", key: "tdate", width: 17 }, { header: "TMS station / order", key: "tst", width: 26 }, { header: "TMS source", key: "tsrc", width: 14 }, { header: "TMS driver", key: "tdrv", width: 20 },
      { header: "TMS litres", key: "tl", width: 12, fmt: LITRES },
      { header: "Pump date", key: "sdate", width: 17 }, { header: "Export · depot", key: "sdep", width: 26 }, { header: "Transaction #", key: "sid", width: 14 },
      { header: "Pump litres", key: "sl", width: 12, fmt: LITRES }, { header: "Pump amount", key: "sa", width: 13, fmt: MONEY2 },
      { header: "Pump − TMS litres", key: "diff", width: 13, fmt: LITRES }, { header: "Days apart", key: "days", width: 8 },
      { header: "Invoice result", key: "inv", width: 22 }, { header: "Invoice #", key: "invno", width: 14 }, { header: "Check", key: "check", width: 22 }, { header: "Notes", key: "notes", width: 30 },
      { header: "Outside period", key: "out", width: 26 },
    ]);
    const inP = (d: string) => d >= c.period.from && d <= c.period.to;
    for (const l of links) {
      const t = l.tmsIds.map((id) => c.tmsById.get(id)!);
      const x = l.systemIds.map((id) => c.txById.get(id)!);
      const inv = l.systemIds.map((id) => c.txInvoice.get(id));
      const ch = [...l.tmsIds, ...l.systemIds].map((id) => c.checkOf.get(id)).find(Boolean);
      const r = sh.addRow({
        status: LINK_LABEL[l.status], gap: GAP_STATUSES.has(l.status) ? "yes" : "", station: l.flags.includes("STATION_DIFFERS") ? "yes" : "",
        date: l.date, reg: t[0]?.registration ?? x[0]?.registration ?? "", fleet: t[0]?.fleetNumber || x[0]?.vehicle || "",
        tdate: j(t.map((r) => (r.hasTime ? ts(r.dateTime) : r.date))), tst: j(uniq(t.map((r) => (r.order ? `${r.order.subcontractor || "Order"} · ${r.order.number}` : r.station)))), tsrc: j(uniq(t.map((r) => r.source))), tdrv: j(uniq(t.map((r) => r.driver))),
        tl: t.length ? n(l.tmsLitres) : null,
        sdate: j(x.map((r) => ts(r.timestamp))), sdep: j(uniq(x.map((r) => `${r.profileCode} · ${r.depot}`))), sid: j(x.map((r) => r.externalId)),
        sl: x.length ? n(l.systemLitres) : null, sa: x.length ? n(sum(x.map((r) => r.amount))) : null,
        diff: l.difference ? n(l.difference) : null, days: l.tmsIds.length && l.systemIds.length ? l.dayGap : null,
        inv: j(uniq(inv.map((i) => INVOICE_STAGE_LABEL[i?.stage ?? "NOT_CHECKED"]))), invno: j(uniq(inv.map((i) => i?.invoiceNumber ?? "").filter(Boolean))),
        check: ch ? CHECK_LABEL[ch.kind] : "",
        notes: j([...l.flags.map((f) => LINK_FLAG_TEXT[f]), ...t.filter((r) => r.order && !r.order.transactionRef).map((r) => `ordered ${r.order!.orderedLitres?.toFixed() ?? "?"} L`)]),
        // A record dated outside the period is shown as the partner of one inside it; it is counted in its own period.
        out: j([...t.filter((r) => !inP(r.date)).map((r) => `TMS ${r.date} ${r.litres.toFixed(2)} L`), ...x.filter((r) => !inP(r.businessDate)).map((r) => `pump ${r.businessDate} ${r.litres.toFixed(2)} L`)]),
      });
      fill(r, MATCHED_STATUSES.has(l.status) ? FILL.green : GAP_STATUSES.has(l.status) ? FILL.red : FILL.gray);
    }
    if (!links.length) sh.addRow({ status: "None" });
  }

  /** Every FMS/RPS transaction of the period with its TMS result, invoice result and fuel-split category. */
  pumpTransactions(name = "Pump transactions", only?: (t: FuelTransaction) => boolean) {
    const { c } = this;
    const linkOf = new Map<string, Link>();
    for (const l of c.links) for (const id of l.systemIds) linkOf.set(id, l);
    const siteOf = new Map(c.bySite.map((r) => [`${r.profileCode}|${r.depot}`, r.siteId]));
    const sh = this.wb.addWorksheet(name);
    header(sh, [
      { header: "Date", key: "date", width: 11 }, { header: "Time", key: "time", width: 7 }, { header: "Export", key: "p", width: 7 }, { header: "Account", key: "fg", width: 15 },
      { header: "Depot", key: "depot", width: 22 }, { header: "Site", key: "site", width: 18 }, { header: "Transaction #", key: "id", width: 13 },
      { header: "Registration", key: "reg", width: 13 }, { header: "Vehicle", key: "veh", width: 30 },
      { header: "Litres", key: "l", width: 11, fmt: LITRES }, { header: "Price", key: "pr", width: 9 }, { header: "Amount", key: "a", width: 13, fmt: MONEY2 },
      { header: "Fuel split", key: "cat", width: 16 }, { header: "Why", key: "why", width: 34 },
      { header: "TMS result", key: "tms", width: 24 }, { header: "TMS litres", key: "tl", width: 11, fmt: LITRES }, { header: "TMS station / order", key: "tst", width: 26 },
      { header: "Invoice result", key: "inv", width: 22 }, { header: "Invoice #", key: "invno", width: 14 }, { header: "Check", key: "check", width: 22 }, { header: "Notes", key: "notes", width: 40 },
    ]);
    const txs = [...c.txById.values()].filter((t) => t.businessDate >= c.period.from && t.businessDate <= c.period.to && (!only || only(t))).sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.externalId.localeCompare(b.externalId));
    for (const t of txs) {
      const l = linkOf.get(t.id)!;
      const inv = c.txInvoice.get(t.id);
      const cat = c.txCategory.get(t.id);
      const tms = l.tmsIds.map((id) => c.tmsById.get(id)!);
      const ch = c.checkOf.get(t.id);
      const r = sh.addRow({
        date: t.businessDate, time: t.timestamp.slice(11, 16), p: t.profileCode, fg: t.fleetGroup ?? "", depot: t.depot, site: this.site(siteOf.get(`${t.profileCode}|${t.depot}`) ?? null), id: t.externalId,
        reg: t.registration, veh: t.vehicle, l: n(t.litres), pr: n(t.unitPrice), a: n(t.amount), cat: cat?.name ?? "", why: cat?.reason ?? "",
        tms: LINK_LABEL[l.status], tl: tms.length ? n(l.tmsLitres) : null, tst: j(uniq(tms.map((r) => (r.order ? `${r.order.subcontractor || "Order"} · ${r.order.number}` : r.station)))),
        inv: INVOICE_STAGE_LABEL[inv?.stage ?? "NOT_CHECKED"], invno: inv?.invoiceNumber ?? "", check: ch ? CHECK_LABEL[ch.kind] : "",
        notes: j([...l.flags.map((f) => LINK_FLAG_TEXT[f]), ...(inv?.note && inv.stage !== "INVOICED" ? [inv.note] : [])]),
      });
      if (GAP_STATUSES.has(l.status) || (inv && INVOICE_GAP_STAGES.has(inv.stage)) || cat?.categoryId === "UNCATEGORISED") fill(r, FILL.amber);
    }
    if (!txs.length) sh.addRow({ date: "None" });
  }

  /* ================================ Invoices ================================ */

  invoiceGroups(name = "Invoice groups", only: (m: MatchResult) => boolean = () => true) {
    const ig = this.wb.addWorksheet(name);
    header(ig, [
      { header: "Result", key: "status", width: 22 }, { header: "Date", key: "date", width: 11 }, { header: "Site", key: "site", width: 22 }, { header: "Account", key: "acct", width: 24 },
      { header: "Txns", key: "cnt", width: 7 }, { header: "Litres dispensed", key: "tl", width: 15, fmt: LITRES }, { header: "Price", key: "tp", width: 10 }, { header: "Expected amount", key: "exp", width: 16, fmt: MONEY2 },
      { header: "Invoice #", key: "inv", width: 14 }, { header: "Litres invoiced", key: "il", width: 15, fmt: LITRES }, { header: "Invoice price", key: "ip", width: 12 }, { header: "Invoiced excl. VAT", key: "ie", width: 16, fmt: MONEY2 },
      { header: "Litres diff.", key: "ld", width: 12, fmt: LITRES }, { header: "Amount diff.", key: "ad", width: 14, fmt: MONEY2 }, { header: "Contract price", key: "cp", width: 12 }, { header: "Transactions", key: "ids", width: 40 }, { header: "Notes", key: "notes", width: 80 },
    ]);
    const ms = this.c.invoiceResult.matches.filter(only);
    for (const m of ms) {
      const noInv = m.status === "UNINVOICED" && !this.covered(m.businessDate);
      const r = ig.addRow({
        status: noInv ? "No invoices loaded" : GROUP_LABEL[m.status], date: m.businessDate, site: this.site(m.siteId), acct: this.account(m.accountId),
        cnt: m.transactionCount, tl: n(m.transactionLitres), tp: n(m.transactionUnitPrice), exp: n(m.expectedAmount), inv: m.invoiceNumber ?? "", il: n(m.invoiceQuantity), ip: n(m.invoiceUnitPrice),
        ie: n(m.invoiceExclTotal), ld: n(m.litreVariance), ad: n(m.amountVariance), cp: n(m.contractPrice),
        ids: m.transactionIds.map((id) => this.c.txById.get(id)?.externalId ?? id).join(", "), notes: m.diagnostics.map((d) => d.message).join(" "),
      });
      fill(r, m.status === "MATCHED" ? FILL.green : noInv ? FILL.gray : m.status === "UNINVOICED" || m.status === "NO_TRANSACTIONS" ? FILL.amber : FILL.red);
    }
    if (!ms.length) ig.addRow({ status: "None" });
  }

  /** One row per confirmed invoice of the period: what it billed and how it compared. */
  invoices() {
    const { c, data } = this;
    const ws = this.wb.addWorksheet("Invoices");
    header(ws, [
      { header: "Invoice #", key: "no", width: 14 }, { header: "Date", key: "date", width: 11 }, { header: "Supplier", key: "sup", width: 22 }, { header: "Customer", key: "cust", width: 24 },
      { header: "Reference", key: "ref", width: 24 }, { header: "Site", key: "site", width: 20 }, { header: "Lines", key: "lines", width: 7 },
      { header: "Litres invoiced", key: "il", width: 14, fmt: LITRES }, { header: "Excl. VAT", key: "ex", width: 15, fmt: MONEY2 }, { header: "VAT", key: "vat", width: 13, fmt: MONEY2 }, { header: "Total", key: "tot", width: 15, fmt: MONEY2 },
      { header: "Litres dispensed", key: "dl", width: 14, fmt: LITRES }, { header: "Litres diff.", key: "ld", width: 12, fmt: LITRES }, { header: "Amount diff.", key: "ad", width: 13, fmt: MONEY2 },
      { header: "Result", key: "res", width: 26 }, { header: "AI check", key: "ai", width: 11 }, { header: "File", key: "file", width: 40 },
    ]);
    const held = new Map<string, BatchException>();
    for (const e of c.invoiceResult.exceptions) if (e.holdsRecords && e.invoiceLineIds?.length) for (const id of e.invoiceLineIds) held.set(id, e);
    for (const inv of [...data.invoices].sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number))) {
      const ms = c.invoiceResult.matches.filter((m) => m.invoiceId === inv.id);
      const hold = inv.lines.map((l) => held.get(l.id)).find(Boolean);
      const res = hold
        ? `${EXCEPTION_LABEL[hold.code]}: not counted`
        : ms.length ? uniq(ms.map((m) => GROUP_LABEL[m.status])).join(", ") : "Not counted";
      const bad = !!hold || ms.some((m) => m.status !== "MATCHED");
      const r = ws.addRow({
        no: inv.number, date: inv.date, sup: inv.supplierName, cust: inv.customerName, ref: inv.reference, site: ms[0] ? this.site(ms[0].siteId) : "", lines: inv.lines.length,
        il: n(sum(inv.lines.map((l) => l.quantity))), ex: n(inv.totalExclusive), vat: n(inv.totalVat), tot: n(inv.grandTotal),
        dl: ms.length ? n(sum(ms.map((m) => m.transactionLitres))) : null, ld: ms.length ? n(sum(ms.map((m) => m.litreVariance ?? ZERO))) : null, ad: ms.length ? n(sum(ms.map((m) => m.amountVariance ?? ZERO))) : null,
        res, ai: inv.crossCheckStatus ?? "", file: `${inv.sourceFile}${inv.sourcePages.length ? ` p${inv.sourcePages.join(",")}` : ""}`,
      });
      fill(r, bad ? (hold?.code === "DUPLICATE_INVOICE" ? FILL.gray : FILL.red) : FILL.green);
    }
    if (!data.invoices.length) ws.addRow({ no: "No confirmed invoices in this period" });
  }

  /** Per site and account: dispensed against invoiced. */
  invoicesBySite() {
    const ws = this.wb.addWorksheet("By site");
    header(ws, [
      { header: "Site", key: "site", width: 22 }, { header: "Account", key: "acct", width: 24 },
      { header: "Litres dispensed", key: "dl", width: 15, fmt: LITRES }, { header: "Not invoiced", key: "ni", width: 13, fmt: LITRES }, { header: "No invoices loaded", key: "nl", width: 13, fmt: LITRES },
      { header: "Dispensed, invoiced groups", key: "di", width: 15, fmt: LITRES }, { header: "Litres invoiced", key: "il", width: 15, fmt: LITRES }, { header: "Litres diff.", key: "ld", width: 12, fmt: LITRES },
      { header: "Expected amount", key: "exp", width: 16, fmt: MONEY2 }, { header: "Invoiced excl. VAT", key: "ie", width: 16, fmt: MONEY2 }, { header: "Amount diff.", key: "ad", width: 14, fmt: MONEY2 },
      { header: "Groups", key: "g", width: 8 }, { header: "Groups not matching", key: "gb", width: 10 },
    ]);
    const groups = new Map<string, MatchResult[]>();
    for (const m of this.c.invoiceResult.matches) {
      const k = `${m.siteId}|${m.accountId}`;
      groups.set(k, [...(groups.get(k) ?? []), m]);
    }
    const rowOf = (ms: MatchResult[]) => {
      const inv = ms.filter((m) => m.invoiceQuantity !== null);
      return {
        dl: n(sum(ms.map((m) => m.transactionLitres))),
        ni: n(sum(ms.filter((m) => m.status === "UNINVOICED" && this.covered(m.businessDate)).map((m) => m.transactionLitres))),
        nl: n(sum(ms.filter((m) => m.status === "UNINVOICED" && !this.covered(m.businessDate)).map((m) => m.transactionLitres))),
        di: n(sum(inv.map((m) => m.transactionLitres))), il: n(sum(inv.map((m) => m.invoiceQuantity!))), ld: n(sum(inv.map((m) => m.invoiceQuantity!.minus(m.transactionLitres)))),
        exp: n(sum(inv.map((m) => m.expectedAmount ?? ZERO))), ie: n(sum(inv.map((m) => m.invoiceExclTotal!))), ad: n(sum(inv.map((m) => m.amountVariance ?? ZERO))),
        g: ms.length, gb: ms.filter((m) => m.status !== "MATCHED" && !(m.status === "UNINVOICED" && !this.covered(m.businessDate))).length,
      };
    };
    for (const [k, ms] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
      const [siteId, accountId] = k.split("|") as [string, string];
      const r = ws.addRow({ site: this.site(siteId), acct: this.account(accountId), ...rowOf(ms) });
      if (r.getCell("gb").value) fill(r, FILL.amber);
    }
    ws.addRow({ site: "Total", ...rowOf(this.c.invoiceResult.matches) }).font = { bold: true };
  }

  /* ================================ Vehicles / stations / depots ================================ */

  vehicles() {
    const { c } = this;
    const vs = this.wb.addWorksheet("Vehicles");
    header(vs, [
      { header: "Registration", key: "reg", width: 13 }, { header: "Fleet # / vehicle", key: "fleet", width: 28 },
      { header: "TMS fills", key: "tf", width: 10 }, { header: "TMS litres", key: "tl", width: 13, fmt: LITRES },
      { header: "Pump txns", key: "sf", width: 10 }, { header: "Pump litres", key: "sl", width: 13, fmt: LITRES },
      { header: "Pump − TMS", key: "diff", width: 13, fmt: LITRES }, { header: "Gaps", key: "gaps", width: 7 }, { header: "Checks", key: "checks", width: 8 },
      ...LINK_STATUSES.map((st) => ({ header: LINK_LABEL[st], key: st, width: 12 })),
    ]);
    for (const v of c.byVehicle) {
      const r = vs.addRow({ reg: v.registration, fleet: v.fleetNumber || v.vehicle, tf: v.tms.count, tl: n(v.tms.litres), sf: v.system.count, sl: n(v.system.litres), diff: n(v.difference), gaps: v.gaps, checks: c.checks.filter((x) => x.regKey === v.regKey).length || null, ...Object.fromEntries(LINK_STATUSES.map((st) => [st, v.statuses[st] ?? null])) });
      if (v.gaps) fill(r, FILL.amber);
    }
  }

  stations() {
    const st = this.wb.addWorksheet("TMS stations");
    header(st, [
      { header: "TMS station", key: "st", width: 34 }, { header: "Is site", key: "sites", width: 30 }, { header: "Fills", key: "f", width: 8 }, { header: "Litres", key: "l", width: 13, fmt: LITRES },
      ...LINK_STATUSES.filter((x) => !x.includes("TMS")).map((x) => ({ header: LINK_LABEL[x], key: x, width: 12 })),
    ]);
    for (const r of this.c.byStation) st.addRow({ st: r.station, sites: r.sites.map((x) => this.site(x)).join(", "), f: r.fills.count, l: n(r.fills.litres), ...Object.fromEntries(LINK_STATUSES.map((x) => [x, r.statuses[x]?.count ?? null])) });
  }

  depots() {
    const dp = this.wb.addWorksheet("FMS-RPS depots");
    header(dp, [
      { header: "Export", key: "p", width: 8 }, { header: "Depot", key: "d", width: 26 }, { header: "Site", key: "site", width: 22 }, { header: "Txns", key: "f", width: 8 }, { header: "Litres", key: "l", width: 13, fmt: LITRES },
      ...LINK_STATUSES.filter((x) => !["NOT_IN_EXPORTS", "OTHER_STATION", "ORDER_OPEN"].includes(x)).map((x) => ({ header: LINK_LABEL[x], key: x, width: 12 })),
      ...INVOICE_STAGES.map((x) => ({ header: INVOICE_STAGE_LABEL[x], key: x, width: 12 })),
    ]);
    for (const r of this.c.bySite) {
      dp.addRow({
        p: r.profileCode, d: r.depot, site: this.site(r.siteId), f: r.system.count, l: n(r.system.litres),
        ...Object.fromEntries(LINK_STATUSES.map((x) => [x, r.statuses[x]?.count ?? null])), ...Object.fromEntries(INVOICE_STAGES.map((x) => [x, r.invoice[x]?.count ?? null])),
      });
    }
  }

  /* ================================ Fuel split / subcontractors ================================ */

  fuelSplit() {
    const sp = this.wb.addWorksheet("Fuel split");
    header(sp, [
      { header: "Category", key: "c", width: 22 }, { header: "Transactions", key: "n", width: 13 }, { header: "Litres", key: "l", width: 14, fmt: LITRES },
      { header: "Pump amount", key: "a", width: 16, fmt: MONEY2 }, { header: "Litres invoiced, matching", key: "i", width: 16, fmt: LITRES },
    ]);
    for (const r of this.c.fuelSplit) {
      const row = sp.addRow({ c: r.name, n: r.count, l: n(r.litres), a: n(r.amount), i: n(r.invoicedLitres) });
      if (r.categoryId === "UNCATEGORISED" && r.count) row.font = RED_TEXT;
    }
    sp.addRow({ c: "Total", n: this.c.fuelSplit.reduce((a, r) => a + r.count, 0), l: n(sum(this.c.fuelSplit.map((r) => r.litres))), a: n(sum(this.c.fuelSplit.map((r) => r.amount))), i: n(sum(this.c.fuelSplit.map((r) => r.invoicedLitres))) }).font = { bold: true };
  }

  /** Category x site x account (x export). */
  fuelSplitDetail() {
    const { c } = this;
    const siteOf = new Map(c.bySite.map((r) => [`${r.profileCode}|${r.depot}`, r.siteId]));
    const ws = this.wb.addWorksheet("Fuel split by site");
    header(ws, [
      { header: "Category", key: "c", width: 20 }, { header: "Site", key: "s", width: 22 }, { header: "Account", key: "a", width: 16 }, { header: "Export", key: "p", width: 8 },
      { header: "Transactions", key: "n", width: 13 }, { header: "Litres", key: "l", width: 14, fmt: LITRES }, { header: "Pump amount", key: "am", width: 16, fmt: MONEY2 },
    ]);
    const acc = new Map<string, { c: string; s: string; a: string; p: string; n: number; l: Decimal; am: Decimal; order: number }>();
    const order = new Map(c.fuelSplit.map((r, i) => [r.categoryId, i]));
    for (const t of c.txById.values()) {
      if (t.businessDate < c.period.from || t.businessDate > c.period.to) continue;
      const cat = c.txCategory.get(t.id)!;
      const s = this.site(siteOf.get(`${t.profileCode}|${t.depot}`) ?? null);
      const k = `${cat.categoryId}|${s}|${t.fleetGroup ?? ""}|${t.profileCode}`;
      const r = acc.get(k) ?? { c: cat.name, s, a: t.fleetGroup ?? "", p: t.profileCode, n: 0, l: ZERO, am: ZERO, order: order.get(cat.categoryId) ?? 99 };
      r.n++;
      r.l = r.l.plus(t.litres);
      r.am = r.am.plus(t.amount);
      acc.set(k, r);
    }
    for (const r of [...acc.values()].sort((a, b) => a.order - b.order || a.s.localeCompare(b.s) || a.a.localeCompare(b.a) || a.p.localeCompare(b.p))) ws.addRow({ ...r, l: n(r.l), am: n(r.am) });
  }

  /** Every pump fill that is subcontractor fuel (Subcontractors category, or linked to a subcontractor's TMS order), per subcontractor. */
  private subcontractorFuel() {
    const { c } = this;
    // A fill not linked to an order is named after the subcontractor whose TMS orders use that vehicle (when exactly
    // one does), else after the name on the pump record.
    const subsOfVehicle = new Map<string, Set<string>>();
    for (const t of c.tmsById.values()) {
      if (t.kind !== "SUBCONTRACTOR" || !isSubcontractor(t.order)) continue;
      if (!subsOfVehicle.has(t.regKey)) subsOfVehicle.set(t.regKey, new Set());
      subsOfVehicle.get(t.regKey)!.add(t.order!.subcontractor.trim().toUpperCase());
    }
    const by = new Map<string, { t: FuelTransaction; cat: NonNullable<ReturnType<typeof c.txCategory.get>>; from: string }[]>();
    for (const t of c.txById.values()) {
      if (t.businessDate < c.period.from || t.businessDate > c.period.to) continue;
      const cat = c.txCategory.get(t.id)!;
      if (cat.categoryId !== SUBCONTRACTOR_CATEGORY_ID && !cat.subcontractor) continue;
      const owners = subsOfVehicle.get(regKey(t.registration));
      const [name, from] = cat.subcontractor
        ? [cat.subcontractor.trim().toUpperCase(), "TMS order"]
        : owners?.size === 1 ? [[...owners][0]!, "Vehicle's orders"] : [subcontractorFromPump(t).trim().toUpperCase(), "Pump record"];
      by.set(name, [...(by.get(name) ?? []), { t, cat, from }]);
    }
    return new Map([...by].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, v.sort((x, y) => x.t.timestamp.localeCompare(y.t.timestamp))]));
  }

  subcontractorFills() {
    const { c } = this;
    const linkOf = new Map<string, Link>();
    for (const l of c.links) for (const id of l.systemIds) linkOf.set(id, l);
    const ws = this.wb.addWorksheet("Subcontractor fuel");
    header(ws, [
      { header: "Subcontractor", key: "s", width: 34 }, { header: "Name from", key: "from", width: 15 }, { header: "Date", key: "date", width: 11 }, { header: "Time", key: "time", width: 7 },
      { header: "Export", key: "p", width: 7 }, { header: "Account", key: "fg", width: 15 }, { header: "Depot", key: "d", width: 22 }, { header: "Transaction #", key: "id", width: 13 },
      { header: "Registration", key: "reg", width: 13 }, { header: "TMS order", key: "ord", width: 14 },
      { header: "Litres", key: "l", width: 11, fmt: LITRES }, { header: "Price", key: "pr", width: 9 }, { header: "Amount", key: "a", width: 13, fmt: MONEY2 },
      { header: "TMS result", key: "tms", width: 22 }, { header: "Invoice result", key: "inv", width: 22 }, { header: "Invoice #", key: "invno", width: 14 },
    ]);
    for (const [name, rows] of this.subcontractorFuel()) {
      for (const { t, from } of rows) {
        const l = linkOf.get(t.id)!;
        const inv = c.txInvoice.get(t.id);
        const order = l.tmsIds.map((id) => c.tmsById.get(id)!.order).find(Boolean);
        const r = ws.addRow({
          s: name, from, date: t.businessDate, time: t.timestamp.slice(11, 16), p: t.profileCode, fg: t.fleetGroup ?? "", d: t.depot, id: t.externalId, reg: t.registration, ord: order?.number ?? "",
          l: n(t.litres), pr: n(t.unitPrice), a: n(t.amount), tms: LINK_LABEL[l.status], inv: INVOICE_STAGE_LABEL[inv?.stage ?? "NOT_CHECKED"], invno: inv?.invoiceNumber ?? "",
        });
        if (GAP_STATUSES.has(l.status)) fill(r, FILL.amber);
      }
      const r = ws.addRow({ s: `${name} total`, l: n(sum(rows.map((x) => x.t.litres))), a: n(sum(rows.map((x) => x.t.amount))) });
      r.font = { bold: true };
      fill(r, FILL.gray);
    }
  }

  subcontractorOrders() {
    const sc = this.wb.addWorksheet("Orders by subcontractor");
    header(sc, [
      { header: "Subcontractor", key: "s", width: 40 }, { header: "Fills", key: "f", width: 8 }, { header: "Litres", key: "l", width: 13, fmt: LITRES },
      { header: "Matched", key: "m", width: 9 }, { header: "Gaps", key: "g", width: 7 }, { header: "Not filled", key: "o", width: 10 }, { header: "Litres ordered, not filled", key: "ol", width: 14, fmt: LITRES },
    ]);
    for (const r of this.c.bySubcontractor) {
      const cnt = (set: Set<string>) => [...set].reduce((a, st) => a + (r.statuses[st as keyof typeof r.statuses]?.count ?? 0), 0);
      const open = r.statuses.ORDER_OPEN?.count ?? 0;
      const row = sc.addRow({ s: r.name || "Order not in the export", f: r.records.count - open, l: n(r.records.litres), m: cnt(MATCHED_STATUSES), g: cnt(GAP_STATUSES), o: open, ol: n(r.openOrderedLitres) });
      if (cnt(GAP_STATUSES)) fill(row, FILL.amber);
    }
    if (!this.c.bySubcontractor.length) sc.addRow({ s: "No subcontractor orders in this period" });
  }

  async build(): Promise<{ buffer: Buffer; fileName: string }> {
    const { c } = this;
    const gapLinks = c.links.filter((l) => GAP_STATUSES.has(l.status));
    const orderLinks = c.links.filter((l) => l.tmsIds.some((id) => c.tmsById.get(id)!.kind === "SUBCONTRACTOR"));
    const invoiceGap = (m: MatchResult) => m.status !== "MATCHED" && !(m.status === "UNINVOICED" && !this.covered(m.businessDate));
    switch (this.kind) {
      case "full":
        this.summaryFull(); this.sources(); this.exceptions(); this.dayByDay(); this.checks();
        this.lines("Gaps", gapLinks); this.lines("All lines", c.links); this.pumpTransactions();
        this.invoicesBySite(); this.invoices(); this.invoiceGroups();
        this.vehicles(); this.stations(); this.depots();
        this.fuelSplit(); this.fuelSplitDetail(); this.subcontractorFills(); this.subcontractorOrders();
        break;
      case "gaps":
        this.summaryGaps(); this.lines("Gaps", gapLinks); this.checks(); this.invoiceGroups("Invoice gaps", invoiceGap);
        this.exceptions((e) => e.severity !== "INFO"); this.sources();
        break;
      case "invoices":
        this.summaryInvoices(); this.invoicesBySite(); this.invoices(); this.invoiceGroups();
        this.exceptions((e) => INVOICE_CODES.has(e.code)); this.sources();
        break;
      case "split":
        this.summarySplit(); this.fuelSplitDetail(); this.pumpTransactions("Transactions"); this.sources();
        break;
      case "subcontractors":
        this.summarySubcontractors(); this.subcontractorFills(); this.subcontractorOrders(); this.lines("Order lines", orderLinks); this.sources();
        break;
      case "vehicles":
        this.summaryVehicles(); this.vehicles();
        this.lines("Lines by vehicle", [...c.links].sort((a, b) => a.regKey.localeCompare(b.regKey) || a.date.localeCompare(b.date) || a.key.localeCompare(b.key)));
        this.checks(); this.sources();
        break;
    }
    const buffer = Buffer.from(await this.wb.xlsx.writeBuffer());
    return { buffer, fileName: `${REPORTS[this.kind].file}-${c.period.from}-to-${c.period.to}.xlsx` };
  }
}

export function buildReport(kind: ReportKind, data: LoadedComparison, meta: ReportMeta) {
  return new Report(data, kind, meta).build();
}

/** The full comparison workbook (Export Excel on the comparison page). */
export const buildCompareWorkbook = (data: LoadedComparison, meta: ReportMeta) => buildReport("full", data, meta);
