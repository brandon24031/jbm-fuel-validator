import Link from "next/link";
import { Fragment } from "react";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { comparePeriod, loadComparison, type LoadedComparison } from "@/lib/server/compare";
import { getSetting } from "@/lib/server/settings";
import { Card, Empty, PageHeader, StatusBadge, Tabs, fmtL, fmtR } from "@/components/ui";
import { Diff, InvoiceBadge, LINK_HELP, LinkBadge, Tile } from "@/components/compare";
import { PERMISSIONS, type Permission } from "@/lib/permissions";
import { GAP_STATUSES, LINK_LABEL, LINK_STATUSES, MATCHED_STATUSES, type Link as CLink, type LinkStatus } from "@/lib/compare/tmsMatch";
import { INVOICE_STAGES, INVOICE_STAGE_LABEL, type InvoiceStage } from "@/lib/compare/pipeline";
import type { MatchStatus } from "@/lib/reconcile/engine";

type SP = { denied?: string; from?: string; to?: string; view?: string; status?: string; inv?: string; q?: string; day?: string; page?: string; gstatus?: string };

const PAGE_SIZE = 500;
const n = (x: number) => x.toLocaleString("en-ZA");
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : "—");
const GROUP_STATUSES: MatchStatus[] = ["MATCHED", "QTY_VARIANCE", "PRICE_VARIANCE", "AMOUNT_VARIANCE", "UNINVOICED", "NO_TRANSACTIONS"];

export default async function ComparePage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePagePermission("reports.view");
  const sp = await searchParams;
  const period = await comparePeriod(sp);
  const view = sp.view ?? "overview";
  const [data, settings, tmsCount, txCount] = await Promise.all([loadComparison(period.from, period.to), getSetting("comparison"), prisma.tmsRecord.count({ where: { kind: "FLEET" } }), prisma.fuelTransaction.count()]);
  const { c } = data;
  const href = (p: Partial<SP>) => {
    const q = new URLSearchParams({ from: period.from, to: period.to });
    for (const [k, v] of Object.entries(p)) if (v) q.set(k, v);
    return `/?${q.toString()}`;
  };
  const s = c.summary;
  const gapLines = LINK_STATUSES.filter((x) => GAP_STATUSES.has(x)).reduce((a, x) => a + s.linksByStatus[x], 0);
  const matchedLines = LINK_STATUSES.filter((x) => MATCHED_STATUSES.has(x)).reduce((a, x) => a + s.linksByStatus[x], 0);
  const groups = c.invoiceResult.matches.length;
  const groupGaps = groups - s.groupsByStatus.MATCHED;
  const notCovered = data.coverage.filter((x) => !x.from || x.from > period.from || (x.to ?? "") < period.to);

  return (
    <>
      <PageHeader
        title="Fuel comparison"
        subtitle={<>TMS → FMS / RPS → invoices · tolerance {settings.litreTolerance} L, ±{settings.dateWindowDays} day</>}
        actions={user.permissions.has("reports.export") ? <a className="btn" href={`/api/compare/export?from=${period.from}&to=${period.to}`}>Export Excel</a> : undefined}
      />
      {sp.denied && (
        <div className="mb-4 rounded-md border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900">
          You do not have access to that page ({PERMISSIONS[sp.denied as Permission] ?? sp.denied}).
        </div>
      )}
      <form className="card mb-4 flex flex-wrap items-end gap-3 px-4 py-3" method="get">
        <div><label className="label" htmlFor="from">From</label><input id="from" name="from" type="date" className="input" defaultValue={period.from} /></div>
        <div><label className="label" htmlFor="to">To</label><input id="to" name="to" type="date" className="input" defaultValue={period.to} /></div>
        <input type="hidden" name="view" value={view} />
        <button className="btn">Compare</button>
      </form>

      {(tmsCount === 0 || txCount === 0) && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          {`Missing: ${[tmsCount === 0 && "TMS export", txCount === 0 && "FMS / RPS exports"].filter(Boolean).join(", ")}. `}<Link className="underline" href="/imports">Import</Link>
        </div>
      )}
      {!c.integrity.ok && (
        <div className="mb-4 rounded-md border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900">
          <b>Self-check failed: do not rely on these figures.</b> {c.integrity.failures.join(" ")}
        </div>
      )}
      {notCovered.length > 0 && tmsCount > 0 && txCount > 0 && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          Data does not cover the whole period: {notCovered.map((x) => `${x.source} ${x.from ?? "none"} → ${x.to ?? "none"}`).join(", ")}
        </div>
      )}
      {data.pendingInvoices > 0 && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          {data.pendingInvoices} invoice(s) in this period await review. <Link className="underline" href="/invoices?status=PENDING">Review</Link>
        </div>
      )}

      {data.newSites.length > 0 && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          <b>{`${data.newSites.length} new site${data.newSites.length === 1 ? "" : "s"} to set up:`}</b>{" "}
          {data.newSites.slice(0, 6).map((x) => x.name).join(", ")}{data.newSites.length > 6 ? ` +${data.newSites.length - 6}` : ""}.{" "}
          {user.permissions.has("reference.manage") && <Link className="underline" href="/reference?tab=sites">Set up</Link>}
        </div>
      )}

      {/* ------------------------- The flow ------------------------- */}
      <div className="mb-4 grid grid-cols-1 items-stretch gap-2 lg:grid-cols-[1fr_auto_1fr_auto_1fr]">
        <FlowBox title="TMS" count={`${n(s.tms.count - s.tmsOrders.count)} fills${s.tmsOrders.count ? ` · ${n(s.tmsOrders.count)} orders` : ""}`} litres={s.tms.litres} note={<>At FMS/RPS stations: {fmtL(s.tms.litres.minus(s.tmsByStatus.OTHER_STATION.litres))} L</>} />
        <FlowArrow
          title="TMS ↔ FMS/RPS"
          ok={`${n(matchedLines)} matched`}
          gaps={gapLines}
          gapHref={href({ view: "lines", status: "gaps" })}
          note={`${pct(s.tmsByStatus.MATCHED.count + s.tmsByStatus.MATCHED_DATE.count + s.tmsByStatus.MATCHED_SPLIT.count, s.tms.count)} of TMS fills matched`}
        />
        <FlowBox title="FMS / RPS" count={`${n(s.system.count)} transactions`} litres={s.system.litres} note={<>TMS vehicles: {fmtL(s.system.litres.minus(s.systemByStatus.VEHICLE_NOT_IN_TMS.litres))} L</>} />
        <FlowArrow
          title="FMS/RPS ↔ Invoices"
          ok={`${n(s.groupsByStatus.MATCHED)} of ${n(groups)} groups match`}
          gaps={groupGaps}
          gapHref={href({ view: "invoices", gstatus: "gaps" })}
          note={`${fmtL(s.systemByInvoice.INVOICED.litres)} L invoiced correctly`}
        />
        <FlowBox title="Invoices (confirmed)" count={`${n(c.invoiceResult.totals.invoicesInScope)} invoices`} litres={s.invoicedLitres} note={<>Invoiced − dispensed: <Diff v={s.netLitreVariance} /> L · <span className={s.netAmountVariance.isZero() ? "" : "text-red-700"}>{fmtR(s.netAmountVariance)}</span></>} />
      </div>

      <Tabs
        active={view}
        tabs={[
          { key: "overview", label: "Overview", href: href({ view: "overview" }) },
          { key: "lines", label: `TMS ↔ FMS/RPS lines${gapLines ? ` (${n(gapLines)} gaps)` : ""}`, href: href({ view: "lines", status: "gaps" }) },
          { key: "invoices", label: `FMS/RPS ↔ Invoices${groupGaps ? ` (${n(groupGaps)} gaps)` : ""}`, href: href({ view: "invoices" }) },
          { key: "vehicles", label: "By vehicle", href: href({ view: "vehicles" }) },
        ]}
      />

      {view === "overview" && <Overview data={data} href={href} />}
      {view === "lines" && <Lines data={data} sp={sp} href={href} />}
      {view === "invoices" && <Invoices data={data} sp={sp} href={href} />}
      {view === "vehicles" && <Vehicles data={data} href={href} />}
    </>
  );
}

function FlowBox({ title, count, litres, note }: { title: string; count: string; litres: { toString(): string }; note: React.ReactNode }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{title}</div>
      <div className="num mt-1 text-left text-2xl font-semibold">{fmtL(litres)} L</div>
      <div className="text-sm text-slate-700">{count}</div>
      <div className="mt-1 text-xs text-slate-500">{note}</div>
    </div>
  );
}

function FlowArrow({ title, ok, gaps, gapHref, note }: { title: string; ok: string; gaps: number; gapHref: string; note: string }) {
  return (
    <div className="flex min-w-44 flex-col items-center justify-center px-2 py-2 text-center">
      <div className="text-xs font-semibold text-slate-600">{title}</div>
      <div className="my-1 text-2xl leading-none text-slate-400" aria-hidden>→</div>
      <div className="text-xs text-green-800">{ok}</div>
      {gaps > 0 ? <Link href={gapHref} className="text-sm font-semibold text-red-700 underline">{n(gaps)} gap{gaps === 1 ? "" : "s"}</Link> : <div className="text-sm font-semibold text-green-700">no gaps</div>}
      <div className="text-xs text-slate-500">{note}</div>
    </div>
  );
}

type Href = (p: Partial<SP>) => string;

/* =============================== Overview =============================== */

function Overview({ data, href }: { data: LoadedComparison; href: Href }) {
  const { c } = data;
  const s = c.summary;
  const tile = (st: LinkStatus) => (
    <Tile
      key={st}
      label={LINK_LABEL[st]}
      help={LINK_HELP[st]}
      tone={MATCHED_STATUSES.has(st) ? "green" : GAP_STATUSES.has(st) ? "red" : "gray"}
      count={s.linksByStatus[st]}
      litres={null}
      extra={<>TMS {fmtL(s.tmsByStatus[st].litres)} L · FMS/RPS {fmtL(s.systemByStatus[st].litres)} L</>}
      href={href({ view: "lines", status: st })}
    />
  );
  return (
    <>
      <Card title="Step 1: TMS fills against FMS / RPS pump transactions" actions={<span className="text-xs text-slate-500">{s.stationDiffers ? `${n(s.stationDiffers)} matched at a different station` : ""}</span>}>
        <div className="mb-2 text-xs font-semibold text-slate-500">Matched</div>
        <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">{(["MATCHED", "MATCHED_DATE", "MATCHED_SPLIT"] as LinkStatus[]).map(tile)}</div>
        <div className="mb-2 text-xs font-semibold text-red-700">Gaps to explain</div>
        <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">{(["LITRES_DIFFER", "NOT_IN_EXPORTS", "NOT_IN_TMS"] as LinkStatus[]).map(tile)}</div>
        <div className="mb-2 text-xs font-semibold text-slate-500">Not expected on the other side</div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{(["OTHER_STATION", "VEHICLE_NOT_IN_TMS", "ORDER_OPEN"] as LinkStatus[]).map(tile)}</div>
      </Card>

      <Card title="Step 2: FMS / RPS pump transactions against confirmed invoices">
        <div className="mb-3 grid grid-cols-2 gap-2 lg:grid-cols-5">
          {INVOICE_STAGES.map((st) => (
            <Tile key={st} label={INVOICE_STAGE_LABEL[st]} tone={st === "INVOICED" ? "green" : st === "NOT_INVOICED" ? "amber" : st === "EXCLUDED" ? "gray" : "red"} count={s.systemByInvoice[st].count} litres={s.systemByInvoice[st].litres} extra="transactions" href={href({ view: "lines", status: "all", inv: st })} />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-6">
          {GROUP_STATUSES.map((st) => (
            <Tile key={st} label={st === "NO_TRANSACTIONS" ? "Invoice without transactions" : st.replaceAll("_", " ").toLowerCase().replace(/^./, (x) => x.toUpperCase())} tone={st === "MATCHED" ? "green" : st === "UNINVOICED" || st === "NO_TRANSACTIONS" ? "amber" : "red"} count={s.groupsByStatus[st]} extra="day / site / account groups" href={href({ view: "invoices", gstatus: st })} />
          ))}
        </div>
      </Card>

      <Card title="Fuel split">
        <table className="data">
          <thead><tr><th>Category</th><th className="num">Transactions</th><th className="num">Litres</th><th className="num">Share</th><th className="num">Pump amount</th><th className="num">Litres invoiced, matching</th></tr></thead>
          <tbody>
            {c.fuelSplit.map((r) => (
              <tr key={r.categoryId} className={r.categoryId === "UNCATEGORISED" && r.count ? "font-semibold text-red-700" : ""}>
                <td>{r.name}{r.categoryId === "UNCATEGORISED" && r.count ? <> · <Link className="underline" href="/reference?tab=split">add a rule</Link></> : ""}</td>
                <td className="num">{n(r.count)}</td>
                <td className="num">{fmtL(r.litres)}</td>
                <td className="num">{pct(Number(r.litres.toString()), Number(s.system.litres.toString()))}</td>
                <td className="num">{fmtR(r.amount)}</td>
                <td className="num">{fmtL(r.invoicedLitres)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {c.bySubcontractor.length > 0 && (
        <Card title="Subcontractors (TMS orders)">
          <div className="overflow-auto">
            <table className="data">
              <thead><tr><th>Subcontractor</th><th className="num">Fills</th><th className="num">Litres</th><th className="num">Matched</th><th className="num">Gaps</th><th className="num">Not filled</th><th className="num">Litres ordered, not filled</th></tr></thead>
              <tbody>
                {c.bySubcontractor.map((r) => {
                  const cnt = (set: Set<LinkStatus>) => [...set].reduce((a, st) => a + (r.statuses[st]?.count ?? 0), 0);
                  const open = r.statuses.ORDER_OPEN?.count ?? 0;
                  const gaps = cnt(GAP_STATUSES);
                  return (
                    <tr key={r.name || "-"}>
                      <td>{r.name || <span className="text-slate-500">Order not in the export</span>}</td>
                      <td className="num">{n(r.records.count - open)}</td>
                      <td className="num">{fmtL(r.records.litres)}</td>
                      <td className="num">{n(cnt(MATCHED_STATUSES))}</td>
                      <td className="num">{gaps ? <span className="font-semibold text-red-700">{n(gaps)}</span> : "0"}</td>
                      <td className="num">{n(open)}</td>
                      <td className="num">{fmtL(r.openOrderedLitres)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card title="Day by day">
        <div className="overflow-auto">
          <table className="data">
            <thead>
              <tr>
                <th>Date</th>
                <th className="num">TMS fills</th><th className="num">TMS litres</th>
                <th className="num">FMS/RPS txns</th><th className="num">FMS/RPS litres</th>
                <th className="num" title="(FMS/RPS litres for TMS vehicles) − (TMS litres at FMS/RPS stations)">TMS → FMS/RPS difference</th>
                <th className="num">TMS gaps</th>
                <th className="num">Invoiced litres</th>
                <th className="num" title="Invoiced litres − litres dispensed in invoice groups">Invoice − dispensed</th>
                <th className="num">Invoice gaps</th>
              </tr>
            </thead>
            <tbody>
              {c.byDay.map((d) => (
                <tr key={d.date}>
                  <td><Link className="underline" href={href({ view: "lines", status: "all", day: d.date })}>{d.date}</Link></td>
                  <td className="num">{n(d.tms.count)}</td><td className="num">{fmtL(d.tms.litres)}</td>
                  <td className="num">{n(d.system.count)}</td><td className="num">{fmtL(d.system.litres)}</td>
                  <td className="num"><Diff v={d.comparableDifference} /></td>
                  <td className="num">{d.tmsGaps ? <Link className="font-semibold text-red-700 underline" href={href({ view: "lines", status: "gaps", day: d.date })}>{d.tmsGaps}</Link> : <span className="text-green-700">0</span>}</td>
                  <td className="num">{fmtL(d.invoicedLitres)}</td>
                  <td className="num"><Diff v={d.invoicedLitres.minus(d.groupedLitres)} /></td>
                  <td className="num">{d.invoiceGaps ? <Link className="font-semibold text-red-700 underline" href={href({ view: "invoices", gstatus: "gaps", day: d.date })}>{d.invoiceGaps}</Link> : <span className="text-green-700">0</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-x-5 xl:grid-cols-2">
        <Card title="TMS by station">
          <table className="data">
            <thead><tr><th>TMS station</th><th>Is site</th><th className="num">Fills</th><th className="num">Litres</th><th className="num">Matched</th><th className="num">Gaps</th></tr></thead>
            <tbody>
              {c.byStation.map((r) => {
                const matched = [...MATCHED_STATUSES].reduce((a, st) => a + (r.statuses[st]?.count ?? 0), 0);
                const gaps = [...GAP_STATUSES].reduce((a, st) => a + (r.statuses[st]?.count ?? 0), 0);
                return (
                  <tr key={r.station}>
                    <td>{r.station}</td>
                    <td>{r.sites.length ? r.sites.map((x) => data.siteName.get(x) ?? x).join(", ") : <span className="text-slate-500">no FMS/RPS export</span>}</td>
                    <td className="num">{n(r.fills.count)}</td><td className="num">{fmtL(r.fills.litres)}</td>
                    <td className="num">{n(matched)}</td>
                    <td className="num">{gaps ? <span className="font-semibold text-red-700">{n(gaps)}</span> : "0"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
        <Card title="FMS / RPS by depot">
          <div className="overflow-auto">
            <table className="data">
              <thead><tr><th>Export / depot</th><th className="num">Txns</th><th className="num">Litres</th><th className="num">In TMS</th><th className="num">Not in TMS</th><th className="num">Not tracked</th><th className="num">Invoiced OK</th><th className="num">Invoice gaps</th></tr></thead>
              <tbody>
                {c.bySite.map((r) => {
                  const inTms = [...MATCHED_STATUSES, "LITRES_DIFFER" as LinkStatus].reduce((a, st) => a + (r.statuses[st]?.count ?? 0), 0);
                  const invGaps = (["INVOICE_DIFFERS", "NOT_INVOICED", "NOT_CHECKED"] as InvoiceStage[]).reduce((a, st) => a + (r.invoice[st]?.count ?? 0), 0);
                  return (
                    <tr key={`${r.profileCode}|${r.depot}`}>
                      <td>{r.profileCode} · {r.depot}{!r.siteId ? <span className="text-red-700"> (not mapped to a site)</span> : data.newSites.some((x) => x.id === r.siteId) ? <span className="text-amber-700"> (new site, set-up needed)</span> : ""}</td>
                      <td className="num">{n(r.system.count)}</td><td className="num">{fmtL(r.system.litres)}</td>
                      <td className="num">{n(inTms)}</td>
                      <td className="num">{r.statuses.NOT_IN_TMS?.count ? <span className="font-semibold text-red-700">{n(r.statuses.NOT_IN_TMS.count)}</span> : "0"}</td>
                      <td className="num">{n(r.statuses.VEHICLE_NOT_IN_TMS?.count ?? 0)}</td>
                      <td className="num">{n(r.invoice.INVOICED?.count ?? 0)}</td>
                      <td className="num">{invGaps ? <span className="font-semibold text-red-700">{n(invGaps)}</span> : "0"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </>
  );
}

/* =============================== Lines =============================== */

function filterLines(c: LoadedComparison["c"], sp: SP): CLink[] {
  const status = sp.status ?? "gaps";
  const q = (sp.q ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.links.filter((l) => {
    if (status === "gaps" && !GAP_STATUSES.has(l.status)) return false;
    if (status === "matched" && !MATCHED_STATUSES.has(l.status)) return false;
    if (status === "station" && !l.flags.includes("STATION_DIFFERS")) return false;
    if (status === "orders" && !l.tmsIds.some((id) => c.tmsById.get(id)?.kind === "SUBCONTRACTOR")) return false;
    if ((LINK_STATUSES as string[]).includes(status) && l.status !== status) return false;
    if (sp.day && l.date !== sp.day) return false;
    if (q && !l.regKey.includes(q)) return false;
    if (sp.inv && !l.systemIds.some((id) => c.txInvoice.get(id)?.stage === sp.inv)) return false;
    return true;
  });
}

function Lines({ data, sp, href }: { data: LoadedComparison; sp: SP; href: Href }) {
  const { c } = data;
  const all = filterLines(c, sp);
  const page = Math.max(1, Number(sp.page) || 1);
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const rows = all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const status = sp.status ?? "gaps";
  return (
    <Card title={`${n(all.length)} line(s)`}>
      <form method="get" className="mb-3 flex flex-wrap items-end gap-3">
        <input type="hidden" name="from" value={c.period.from} /><input type="hidden" name="to" value={c.period.to} /><input type="hidden" name="view" value="lines" />
        <div>
          <label className="label">Comparison result</label>
          <select name="status" className="input" defaultValue={status}>
            <option value="gaps">Gaps to explain</option>
            <option value="all">All lines</option>
            <option value="matched">All matched</option>
            <option value="station">Matched, but the TMS station differs</option>
            <option value="orders">Subcontractor orders</option>
            {LINK_STATUSES.map((st) => <option key={st} value={st}>{LINK_LABEL[st]}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Invoice result</label>
          <select name="inv" className="input" defaultValue={sp.inv ?? ""}>
            <option value="">Any</option>
            {INVOICE_STAGES.map((st) => <option key={st} value={st}>{INVOICE_STAGE_LABEL[st]}</option>)}
          </select>
        </div>
        <div><label className="label">Day</label><input name="day" type="date" className="input" defaultValue={sp.day ?? ""} min={c.period.from} max={c.period.to} /></div>
        <div><label className="label">Registration</label><input name="q" className="input" defaultValue={sp.q ?? ""} placeholder="e.g. DGY675NC" /></div>
        <button className="btn">Filter</button>
        <Link className="btn btn-secondary" href={href({ view: "lines", status: "all" })}>Clear</Link>
      </form>
      {rows.length === 0 ? <Empty>No lines match this filter.</Empty> : (
        <div className="max-h-[75vh] overflow-auto">
          <table className="data">
            <thead>
              <tr>
                <th>Result</th><th>Date</th><th>Vehicle</th>
                <th className="border-l border-slate-300">TMS date</th><th>TMS station / order</th><th>Source</th><th className="num">TMS litres</th>
                <th className="border-l border-slate-300">Pump date</th><th>Depot</th><th>Transaction</th><th className="num">Pump litres</th>
                <th className="num border-l border-slate-300">Difference</th>
                <th>Invoice</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => {
                const t = l.tmsIds.map((id) => c.tmsById.get(id)!);
                const x = l.systemIds.map((id) => c.txById.get(id)!);
                const inv = l.systemIds.map((id) => c.txInvoice.get(id));
                const stages = [...new Set(inv.map((i) => i?.stage ?? "NOT_CHECKED"))] as InvoiceStage[];
                const invNos = [...new Set(inv.map((i) => i?.invoiceNumber).filter(Boolean))];
                const lines = (items: React.ReactNode[]) => items.map((v, i) => <div key={i}>{v}</div>);
                return (
                  <tr key={l.key}>
                    <td><LinkBadge status={l.status} />{l.flags.includes("STATION_DIFFERS") && <div className="mt-0.5 text-xs text-amber-700">station differs</div>}{l.flags.includes("REG_DIFFERS") && <div className="mt-0.5 text-xs text-amber-700">registration differs</div>}{l.flags.includes("REF_CONFLICT") && <div className="mt-0.5 text-xs text-red-700">transaction ref ambiguous</div>}{l.dayGap > 0 && <div className="mt-0.5 text-xs text-slate-500">{l.dayGap} day(s) apart</div>}</td>
                    <td className="whitespace-nowrap">{l.date}</td>
                    <td><Link className="underline" href={href({ view: "lines", status: "all", q: l.regKey })}>{t[0]?.registration ?? x[0]?.registration}</Link>{t[0]?.fleetNumber && <div className="text-xs text-slate-500">{t[0].fleetNumber}</div>}{!t[0] && x[0]?.vehicle && <div className="text-xs text-slate-500">{x[0].vehicle}</div>}</td>
                    <td className="whitespace-nowrap border-l border-slate-200">{lines(t.map((r) => (r.hasTime ? r.dateTime.replace("T", " ").slice(0, 16) : r.date)))}</td>
                    <td>{lines(t.map((r) => (r.order ? <>{r.order.subcontractor || "Order"} · {r.order.number}</> : r.station)))}</td>
                    <td className="text-xs">{lines(t.map((r) => r.source))}</td>
                    <td className="num">{lines(t.map((r) => (r.order && !r.order.transactionRef ? <span className="text-slate-500">ordered {fmtL(r.order.orderedLitres ?? r.litres)}</span> : fmtL(r.litres))))}</td>
                    <td className="whitespace-nowrap border-l border-slate-200">{lines(x.map((r) => r.timestamp.replace("T", " ").slice(0, 16)))}</td>
                    <td>{lines(x.map((r) => `${r.profileCode} · ${r.depot}`))}</td>
                    <td className="text-xs">{lines(x.map((r) => r.externalId))}</td>
                    <td className="num">{lines(x.map((r) => fmtL(r.litres)))}</td>
                    <td className="num border-l border-slate-200 font-medium"><Diff v={l.difference} /></td>
                    <td>{x.length ? <>{stages.map((st) => <div key={st}><InvoiceBadge stage={st} /></div>)}{invNos.length > 0 && <div className="text-xs text-slate-500">{invNos.join(", ")}</div>}</> : <span className="text-slate-400">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          Page {page} of {pages}:
          {Array.from({ length: pages }, (_, i) => i + 1).map((p) => (
            <Link key={p} className={p === page ? "font-semibold" : "underline"} href={href({ view: "lines", status, inv: sp.inv, day: sp.day, q: sp.q, page: String(p) })}>{p}</Link>
          ))}
          
        </div>
      )}
    </Card>
  );
}

/* =============================== Invoices =============================== */

function Invoices({ data, sp, href }: { data: LoadedComparison; sp: SP; href: Href }) {
  const { c } = data;
  const gstatus = sp.gstatus ?? "all";
  const rows = c.invoiceResult.matches.filter((m) => (gstatus === "all" || (gstatus === "gaps" ? m.status !== "MATCHED" : m.status === gstatus)) && (!sp.day || m.businessDate === sp.day));
  const errors = c.invoiceResult.exceptions.filter((e) => e.severity === "ERROR");
  return (
    <>
      <Card title={`${n(rows.length)} group(s): pump transactions per day, site and account against the invoice line for them`}>
        <form method="get" className="mb-3 flex flex-wrap items-end gap-3">
          <input type="hidden" name="from" value={c.period.from} /><input type="hidden" name="to" value={c.period.to} /><input type="hidden" name="view" value="invoices" />
          <div>
            <label className="label">Result</label>
            <select name="gstatus" className="input" defaultValue={gstatus}>
              <option value="all">All groups</option>
              <option value="gaps">Gaps (anything not matched)</option>
              {GROUP_STATUSES.map((st) => <option key={st} value={st}>{st.replaceAll("_", " ")}</option>)}
            </select>
          </div>
          <div><label className="label">Day</label><input name="day" type="date" className="input" defaultValue={sp.day ?? ""} min={c.period.from} max={c.period.to} /></div>
          <button className="btn">Filter</button>
        </form>
        {rows.length === 0 ? <Empty>No groups match this filter.</Empty> : (
          <div className="max-h-[75vh] overflow-auto">
            <table className="data">
              <thead>
                <tr>
                  <th>Result</th><th>Date</th><th>Site</th><th>Account</th>
                  <th className="num">Txns</th><th className="num">Litres dispensed</th><th className="num">Price</th><th className="num">Expected amount</th>
                  <th className="border-l border-slate-300">Invoice</th><th className="num">Litres invoiced</th><th className="num">Invoice price</th><th className="num">Invoiced excl.</th>
                  <th className="num border-l border-slate-300">Litres diff.</th><th className="num">Amount diff.</th><th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.key}>
                    <td><StatusBadge status={m.status} /></td>
                    <td className="whitespace-nowrap">{m.businessDate}</td>
                    <td>{data.siteName.get(m.siteId) ?? m.siteId}</td>
                    <td>{data.accountName.get(m.accountId) ?? m.accountId}</td>
                    <td className="num">{m.transactionCount ? <Link className="underline" href={href({ view: "lines", status: "all", day: m.businessDate })}>{m.transactionCount}</Link> : 0}</td>
                    <td className="num">{fmtL(m.transactionLitres)}</td>
                    <td className="num">{m.transactionUnitPrice ? fmtR(m.transactionUnitPrice) : "—"}</td>
                    <td className="num">{m.expectedAmount ? fmtR(m.expectedAmount, m.amountDecimals) : "—"}</td>
                    <td className="border-l border-slate-200">{m.invoiceId ? <Link className="underline" href={`/invoices/${m.invoiceId}`}>{m.invoiceNumber}</Link> : <span className="text-slate-400">none</span>}</td>
                    <td className="num">{m.invoiceQuantity ? fmtL(m.invoiceQuantity) : "—"}</td>
                    <td className="num">{m.invoiceUnitPrice ? fmtR(m.invoiceUnitPrice) : "—"}</td>
                    <td className="num">{m.invoiceExclTotal ? fmtR(m.invoiceExclTotal, m.amountDecimals) : "—"}</td>
                    <td className="num border-l border-slate-200"><Diff v={m.litreVariance} /></td>
                    <td className="num">{m.amountVariance ? <span className={m.amountVariance.isZero() ? "" : "text-red-700"}>{fmtR(m.amountVariance, m.amountDecimals)}</span> : "—"}</td>
                    <td className="max-w-md text-xs text-slate-600">{m.diagnostics.map((d) => d.message).join(" ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {errors.length > 0 && (
        <Card title={`Other findings at the invoice step (${errors.length})`}>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {errors.map((e, i) => <li key={i}><span className="font-mono text-xs text-slate-500">{e.code}</span> {e.message}</li>)}
          </ul>
        </Card>
      )}
    </>
  );
}

/* =============================== Vehicles =============================== */

function Vehicles({ data, href }: { data: LoadedComparison; href: Href }) {
  const { c } = data;
  return (
    <Card title={`${n(c.byVehicle.length)} vehicle(s), those with gaps first`}>
      <div className="max-h-[75vh] overflow-auto">
        <table className="data">
          <thead>
            <tr>
              <th>Registration</th><th>Fleet # / vehicle</th>
              <th className="num">TMS fills</th><th className="num">TMS litres</th>
              <th className="num">Pump txns</th><th className="num">Pump litres</th>
              <th className="num">Pump − TMS</th><th className="num">Gaps</th><th>Results</th>
            </tr>
          </thead>
          <tbody>
            {c.byVehicle.map((v) => (
              <tr key={v.regKey}>
                <td><Link className="underline" href={href({ view: "lines", status: "all", q: v.regKey })}>{v.registration}</Link></td>
                <td>{v.fleetNumber || <span className="text-slate-500">{v.vehicle}</span>}</td>
                <td className="num">{n(v.tms.count)}</td><td className="num">{fmtL(v.tms.litres)}</td>
                <td className="num">{n(v.system.count)}</td><td className="num">{fmtL(v.system.litres)}</td>
                <td className="num"><Diff v={v.difference} /></td>
                <td className="num">{v.gaps ? <span className="font-semibold text-red-700">{v.gaps}</span> : "0"}</td>
                <td className="text-xs">
                  {LINK_STATUSES.filter((st) => v.statuses[st]).map((st, i) => (
                    <Fragment key={st}>{i > 0 && " · "}<span className={GAP_STATUSES.has(st) ? "text-red-700" : ""}>{LINK_LABEL[st]} {v.statuses[st]}</span></Fragment>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
