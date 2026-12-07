import "server-only";
import ExcelJS from "exceljs";
import { GAP_STATUSES, LINK_LABEL, LINK_STATUSES, MATCHED_STATUSES, type Link } from "@/lib/compare/tmsMatch";
import { CHECK_KINDS, CHECK_LABEL } from "@/lib/compare/checks";
import { checkConclusion, checkHeadline, hm } from "@/lib/compare/checkText";
import { INVOICE_GAP_STAGES, INVOICE_STAGES, INVOICE_STAGE_LABEL } from "@/lib/compare/pipeline";
import type { LoadedComparison } from "../compare";
import { header, LITRES, MONEY2, n } from "./excelFormat";

const FILL = { green: "FFDFF5E3", red: "FFFDE2E1", amber: "FFFFF1D6", gray: "FFF1F3F5" } as const;
const fill = (row: ExcelJS.Row, argb: string) => {
  row.eachCell({ includeEmpty: true }, (cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
  });
};

/** The comparison as a workbook: summary, day by day, every line, gaps only, invoice groups, vehicles, stations, depots. */
export async function buildCompareWorkbook(data: LoadedComparison): Promise<{ buffer: Buffer; fileName: string }> {
  const { c } = data;
  const s = c.summary;
  const wb = new ExcelJS.Workbook();
  wb.creator = "JBM Fuel Validator";
  wb.created = new Date();

  /* ---------------- Summary (the same two tables as the page; each column adds up to its total) ---------------- */
  const ws = wb.addWorksheet("Summary");
  ws.columns = [{ width: 40 }, { width: 12 }, { width: 16 }, { width: 12 }, { width: 16 }];
  ws.addRow([`Fuel comparison ${c.period.from} to ${c.period.to}`]).font = { bold: true, size: 14 };
  if (data.shortenedBy.length) ws.addRow([`Asked for ${data.requested.from} to ${data.requested.to}; compared ${c.period.from} to ${c.period.to} (${data.shortenedBy.join(", ")})`]);
  if (!c.integrity.ok) ws.addRow([`SELF-CHECK FAILED: ${c.integrity.failures.join(" ")}`]).font = { bold: true, color: { argb: "FFB42318" } };
  if (data.pendingInvoices) ws.addRow([`${data.pendingInvoices} invoice(s) in the period await review and are not included`]);
  ws.addRow([]);
  const head = (cells: string[]) => {
    const r = ws.addRow(cells);
    r.font = { bold: true };
  };
  const row = (label: string, cells: (number | null)[], red = false) => {
    const r = ws.addRow([label, ...cells]);
    [3, 5].forEach((i) => (r.getCell(i).numFmt = LITRES));
    if (red) r.getCell(1).font = { color: { argb: "FFB42318" }, bold: true };
    return r;
  };
  const tl = (t: { count: number; litres: { toString(): string } }) => [t.count, n(t.litres as never)];
  head(["Step 1: TMS ↔ FMS / RPS", "TMS", "Litres", "FMS / RPS", "Litres"]);
  row("TMS fills", [s.tms.count - s.tmsOrders.count, n(s.tms.litres.minus(s.tmsOrders.litres))]);
  row("TMS subcontractor orders", [s.tmsOrders.count, n(s.tmsOrders.litres)]);
  for (const st of LINK_STATUSES) row(LINK_LABEL[st], [...tl(s.tmsByStatus[st]), ...tl(s.systemByStatus[st])], GAP_STATUSES.has(st) && s.linksByStatus[st] > 0);
  row("Total", [...tl(s.tms), ...tl(s.system)]).font = { bold: true };
  ws.addRow([]);
  head(["Checks (fills that cannot be right as recorded)", "Count"]);
  for (const k of CHECK_KINDS) ws.addRow([CHECK_LABEL[k], s.checks[k]]);
  ws.addRow([`Matched at another station than the TMS shows: ${s.stationDiffers}`]);
  ws.addRow([]);
  head(["Step 2: FMS / RPS ↔ invoices", "FMS / RPS", "Litres"]);
  for (const st of INVOICE_STAGES) row(INVOICE_STAGE_LABEL[st], tl(s.systemByInvoice[st]), INVOICE_GAP_STAGES.has(st) && s.systemByInvoice[st].count > 0);
  row("Total", tl(s.system)).font = { bold: true };
  ws.addRow([]);
  head(["Invoice groups (day / site / account)", "Groups"]);
  ws.addRow(["Matched", s.groups.matched]);
  ws.addRow(["Invoiced, differs", s.groups.differ]);
  ws.addRow(["Not invoiced", s.groups.notInvoiced]);
  ws.addRow(["No invoices loaded for the day", s.groups.noInvoices]);
  ws.addRow(["Invoice, no pump records", s.groups.invoiceOnly]);
  ws.addRow([]);
  if (s.invoiced.groups) {
    head(["Invoiced groups only", "Groups", "Litres"]);
    row("Invoiced", [s.invoiced.groups, n(s.invoiced.invoicedLitres)]);
    row("Dispensed", [s.invoiced.groups, n(s.invoiced.dispensedLitres)]);
    row("Invoiced − dispensed", [null, n(s.invoiced.invoicedLitres.minus(s.invoiced.dispensedLitres))]);
    const am = ws.addRow(["Invoiced − expected amount (excl. VAT)", null, n(s.invoiced.amountVariance)]);
    am.getCell(3).numFmt = MONEY2;
  } else ws.addRow(["No confirmed invoices in this period."]);

  /* ---------------- Day by day ---------------- */
  const dd = wb.addWorksheet("Day by day");
  header(dd, [
    { header: "Date", key: "date", width: 12 },
    { header: "TMS fills", key: "tf", width: 10 }, { header: "TMS litres", key: "tl", width: 14, fmt: LITRES },
    { header: "Pump txns", key: "sf", width: 11 }, { header: "Pump litres", key: "sl", width: 14, fmt: LITRES },
    { header: "Gaps", key: "tg", width: 8 },
    { header: "Invoiced litres", key: "il", width: 14, fmt: LITRES }, { header: "Invoice gaps", key: "ig", width: 12 },
  ]);
  for (const d of c.byDay) {
    const r = dd.addRow({
      date: d.date, tf: d.tms.count, tl: n(d.tms.litres), sf: d.system.count, sl: n(d.system.litres), tg: d.tmsGaps,
      il: d.invoiceCovered ? n(d.invoicedLitres) : "no invoices", ig: d.invoiceCovered ? d.invoiceGaps : null,
    });
    if (d.tmsGaps || d.invoiceGaps) fill(r, FILL.amber);
  }

  /* ---------------- Checks: fills that cannot be right as recorded ---------------- */
  const ck = wb.addWorksheet("Checks");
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

  /* ---------------- Lines ---------------- */
  const lineCols = [
    { header: "Result", key: "status", width: 24 }, { header: "Gap?", key: "gap", width: 7 }, { header: "Station differs", key: "station", width: 9 },
    { header: "Date", key: "date", width: 11 }, { header: "Registration", key: "reg", width: 13 }, { header: "Fleet # / vehicle", key: "fleet", width: 26 },
    { header: "TMS date", key: "tdate", width: 17 }, { header: "TMS station", key: "tst", width: 24 }, { header: "TMS source", key: "tsrc", width: 14 }, { header: "TMS driver", key: "tdrv", width: 20 },
    { header: "TMS litres", key: "tl", width: 12, fmt: LITRES },
    { header: "Pump date", key: "sdate", width: 17 }, { header: "Export · depot", key: "sdep", width: 26 }, { header: "Transaction #", key: "sid", width: 14 },
    { header: "Pump litres", key: "sl", width: 12, fmt: LITRES },
    { header: "Pump − TMS litres", key: "diff", width: 13, fmt: LITRES }, { header: "Days apart", key: "days", width: 8 },
    { header: "Invoice result", key: "inv", width: 22 }, { header: "Invoice #", key: "invno", width: 14 }, { header: "Notes", key: "notes", width: 26 },
  ];
  const FLAG_TEXT = { STATION_DIFFERS: "station differs", REG_DIFFERS: "registration differs", REF_CONFLICT: "transaction ref ambiguous" } as const;
  const lineRow = (l: Link) => {
    const t = l.tmsIds.map((id) => c.tmsById.get(id)!);
    const x = l.systemIds.map((id) => c.txById.get(id)!);
    const inv = l.systemIds.map((id) => c.txInvoice.get(id));
    const j = (v: string[]) => v.join(" + ");
    return {
      status: LINK_LABEL[l.status], gap: GAP_STATUSES.has(l.status) ? "yes" : "", station: l.flags.includes("STATION_DIFFERS") ? "yes" : "",
      date: l.date, reg: t[0]?.registration ?? x[0]?.registration ?? "", fleet: t[0]?.fleetNumber || x[0]?.vehicle || "",
      tdate: j(t.map((r) => (r.hasTime ? r.dateTime.replace("T", " ").slice(0, 16) : r.date))), tst: j([...new Set(t.map((r) => (r.order ? `${r.order.subcontractor || "Order"} · ${r.order.number}` : r.station)))]), tsrc: j([...new Set(t.map((r) => r.source))]), tdrv: j([...new Set(t.map((r) => r.driver))]),
      tl: t.length ? n(l.tmsLitres) : null,
      sdate: j(x.map((r) => r.timestamp.replace("T", " ").slice(0, 16))), sdep: j([...new Set(x.map((r) => `${r.profileCode} · ${r.depot}`))]), sid: j(x.map((r) => r.externalId)),
      sl: x.length ? n(l.systemLitres) : null,
      diff: l.difference ? n(l.difference) : null, days: l.tmsIds.length && l.systemIds.length ? l.dayGap : null,
      inv: j([...new Set(inv.map((i) => INVOICE_STAGE_LABEL[i?.stage ?? "NOT_CHECKED"]))]), invno: j([...new Set(inv.map((i) => i?.invoiceNumber ?? "").filter(Boolean))]),
      notes: j([...l.flags.map((f) => FLAG_TEXT[f]), ...t.filter((r) => r.order && !r.order.transactionRef).map((r) => `ordered ${r.order!.orderedLitres?.toFixed() ?? "?"} L`)]),
    };
  };
  const addLines = (name: string, links: Link[]) => {
    const sh = wb.addWorksheet(name);
    header(sh, lineCols);
    for (const l of links) {
      const r = sh.addRow(lineRow(l));
      fill(r, MATCHED_STATUSES.has(l.status) ? FILL.green : GAP_STATUSES.has(l.status) ? FILL.red : FILL.gray);
    }
  };
  addLines("Gaps", c.links.filter((l) => GAP_STATUSES.has(l.status)));
  addLines("All lines", c.links);

  /* ---------------- Invoice groups ---------------- */
  const ig = wb.addWorksheet("Invoice groups");
  header(ig, [
    { header: "Result", key: "status", width: 16 }, { header: "Date", key: "date", width: 11 }, { header: "Site", key: "site", width: 22 }, { header: "Account", key: "acct", width: 24 },
    { header: "Txns", key: "cnt", width: 7 }, { header: "Litres dispensed", key: "tl", width: 15, fmt: LITRES }, { header: "Price", key: "tp", width: 10 }, { header: "Expected amount", key: "exp", width: 16, fmt: MONEY2 },
    { header: "Invoice #", key: "inv", width: 14 }, { header: "Litres invoiced", key: "il", width: 15, fmt: LITRES }, { header: "Invoice price", key: "ip", width: 12 }, { header: "Invoiced excl. VAT", key: "ie", width: 16, fmt: MONEY2 },
    { header: "Litres diff.", key: "ld", width: 12, fmt: LITRES }, { header: "Amount diff.", key: "ad", width: 14, fmt: MONEY2 }, { header: "Notes", key: "notes", width: 80 },
  ]);
  for (const m of c.invoiceResult.matches) {
    const r = ig.addRow({
      status: m.status.replaceAll("_", " "), date: m.businessDate, site: data.siteName.get(m.siteId) ?? m.siteId, acct: data.accountName.get(m.accountId) ?? m.accountId,
      cnt: m.transactionCount, tl: n(m.transactionLitres), tp: n(m.transactionUnitPrice), exp: n(m.expectedAmount), inv: m.invoiceNumber ?? "", il: n(m.invoiceQuantity), ip: n(m.invoiceUnitPrice),
      ie: n(m.invoiceExclTotal), ld: n(m.litreVariance), ad: n(m.amountVariance), notes: m.diagnostics.map((d) => d.message).join(" "),
    });
    fill(r, m.status === "MATCHED" ? FILL.green : m.status === "UNINVOICED" || m.status === "NO_TRANSACTIONS" ? FILL.amber : FILL.red);
  }

  /* ---------------- Vehicles ---------------- */
  const vs = wb.addWorksheet("Vehicles");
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

  /* ---------------- Stations & depots ---------------- */
  const st = wb.addWorksheet("TMS stations");
  header(st, [
    { header: "TMS station", key: "st", width: 34 }, { header: "Is site", key: "sites", width: 30 }, { header: "Fills", key: "f", width: 8 }, { header: "Litres", key: "l", width: 13, fmt: LITRES },
    ...LINK_STATUSES.filter((x) => !x.includes("TMS")).map((x) => ({ header: LINK_LABEL[x], key: x, width: 12 })),
  ]);
  for (const r of c.byStation) st.addRow({ st: r.station, sites: r.sites.map((x) => data.siteName.get(x) ?? x).join(", "), f: r.fills.count, l: n(r.fills.litres), ...Object.fromEntries(LINK_STATUSES.map((x) => [x, r.statuses[x]?.count ?? null])) });
  const sp = wb.addWorksheet("Fuel split");
  header(sp, [
    { header: "Category", key: "c", width: 22 }, { header: "Transactions", key: "n", width: 13 }, { header: "Litres", key: "l", width: 14, fmt: LITRES },
    { header: "Pump amount", key: "a", width: 16, fmt: MONEY2 }, { header: "Litres invoiced, matching", key: "i", width: 16, fmt: LITRES },
  ]);
  for (const r of c.fuelSplit) {
    const row = sp.addRow({ c: r.name, n: r.count, l: n(r.litres), a: n(r.amount), i: n(r.invoicedLitres) });
    if (r.categoryId === "UNCATEGORISED" && r.count) row.font = { bold: true, color: { argb: "FFB42318" } };
  }
  if (c.bySubcontractor.length) {
    const sc = wb.addWorksheet("Subcontractors");
    header(sc, [
      { header: "Subcontractor", key: "s", width: 40 }, { header: "Fills", key: "f", width: 8 }, { header: "Litres", key: "l", width: 13, fmt: LITRES },
      { header: "Matched", key: "m", width: 9 }, { header: "Gaps", key: "g", width: 7 }, { header: "Not filled", key: "o", width: 10 }, { header: "Litres ordered, not filled", key: "ol", width: 14, fmt: LITRES },
    ]);
    for (const r of c.bySubcontractor) {
      const cnt = (set: Set<string>) => [...set].reduce((a, st) => a + (r.statuses[st as keyof typeof r.statuses]?.count ?? 0), 0);
      const open = r.statuses.ORDER_OPEN?.count ?? 0;
      const row = sc.addRow({ s: r.name || "Order not in the export", f: r.records.count - open, l: n(r.records.litres), m: cnt(MATCHED_STATUSES), g: cnt(GAP_STATUSES), o: open, ol: n(r.openOrderedLitres) });
      if (cnt(GAP_STATUSES)) fill(row, FILL.amber);
    }
  }
  const dp = wb.addWorksheet("FMS-RPS depots");
  header(dp, [
    { header: "Export", key: "p", width: 8 }, { header: "Depot", key: "d", width: 26 }, { header: "Site", key: "site", width: 22 }, { header: "Txns", key: "f", width: 8 }, { header: "Litres", key: "l", width: 13, fmt: LITRES },
    ...LINK_STATUSES.filter((x) => !["NOT_IN_EXPORTS", "OTHER_STATION"].includes(x)).map((x) => ({ header: LINK_LABEL[x], key: x, width: 12 })),
    ...INVOICE_STAGES.map((x) => ({ header: INVOICE_STAGE_LABEL[x], key: x, width: 12 })),
  ]);
  for (const r of c.bySite) {
    dp.addRow({
      p: r.profileCode, d: r.depot, site: r.siteId ? (data.siteName.get(r.siteId) ?? r.siteId) : "not mapped", f: r.system.count, l: n(r.system.litres),
      ...Object.fromEntries(LINK_STATUSES.map((x) => [x, r.statuses[x]?.count ?? null])), ...Object.fromEntries(INVOICE_STAGES.map((x) => [x, r.invoice[x]?.count ?? null])),
    });
  }

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, fileName: `fuel-comparison-${c.period.from}-to-${c.period.to}.xlsx` };
}
