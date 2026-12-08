import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { comparePeriod, loadComparison, type LoadedComparison } from "@/lib/server/compare";
import { getSetting } from "@/lib/server/settings";
import { Badge, Card, Empty, Metrics, PageHeader, Tabs, fmtL, fmtR } from "@/components/ui";
import { CheckBadge, Diff, InvoiceBadge, LINK_HELP, LinkBadge } from "@/components/compare";
import { PERMISSIONS, type Permission } from "@/lib/permissions";
import { GAP_STATUSES, LINK_LABEL, LINK_STATUSES, MATCHED_STATUSES, type Link as CLink, type LinkStatus } from "@/lib/compare/tmsMatch";
import { INVOICE_GAP_STAGES, INVOICE_STAGES, INVOICE_STAGE_LABEL, type InvoiceStage } from "@/lib/compare/pipeline";
import { CHECK_KINDS, CHECK_LABEL, type Check, type CheckKind } from "@/lib/compare/checks";
import { checkConclusion, checkHeadline, hm } from "@/lib/compare/checkText";
import type { MatchStatus } from "@/lib/reconcile/engine";
import type { TmsRecord } from "@/lib/ingest/tms";
import type { FuelTransaction } from "@/lib/domain/types";

type SP = { denied?: string; from?: string; to?: string; view?: string; status?: string; inv?: string; q?: string; day?: string; page?: string; gstatus?: string; kind?: string };
type Href = (p: Partial<SP>) => string;
type C = LoadedComparison["c"];

const PAGE_SIZE = 500;
const regKeyOf = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");
const n = (x: number) => x.toLocaleString("en-ZA");
const pct = (a: number, b: number) => (b ? `${(Math.round((a / b) * 1000) / 10).toFixed(1)}%` : "—");
const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const fmtDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** "JBM Kuruman [JBMK]" -> "JBM Kuruman" */
const shortStation = (s: string) => s.replace(/\s*\[[^\]]*\]\s*$/, "") || "no station";
const sumBy = (set: Iterable<LinkStatus>, f: (st: LinkStatus) => number) => [...set].reduce((a, st) => a + f(st), 0);

const GROUP_STATUSES: MatchStatus[] = ["MATCHED", "QTY_VARIANCE", "PRICE_VARIANCE", "AMOUNT_VARIANCE", "UNINVOICED", "NO_TRANSACTIONS"];
const GROUP_LABEL: Record<MatchStatus, string> = {
  MATCHED: "Matched",
  QTY_VARIANCE: "Litres differ",
  PRICE_VARIANCE: "Price differs",
  AMOUNT_VARIANCE: "Amount differs",
  UNINVOICED: "Not invoiced",
  NO_TRANSACTIONS: "Invoice, no pump records",
};

export default async function ComparePage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePagePermission("reports.view");
  const sp = await searchParams;
  const period = await comparePeriod(sp);
  const view = sp.view ?? "overview";
  const [data, settings, tmsCount, txCount] = await Promise.all([loadComparison(period.from, period.to), getSetting("comparison"), prisma.tmsRecord.count({ where: { kind: "FLEET" } }), prisma.fuelTransaction.count()]);
  const { c } = data;
  const href: Href = (p) => {
    const q = new URLSearchParams({ from: period.from, to: period.to });
    for (const [k, v] of Object.entries(p)) if (v) q.set(k, v);
    return `/?${q.toString()}`;
  };
  const s = c.summary;
  const gapLines = sumBy(GAP_STATUSES, (st) => s.linksByStatus[st]);
  const checks = c.checks.length;
  const comparedTms = sumBy([...MATCHED_STATUSES, ...GAP_STATUSES], (st) => s.tmsByStatus[st].count);
  const matchedTms = sumBy(MATCHED_STATUSES, (st) => s.tmsByStatus[st].count);
  const inv = s.invoiced;

  return (
    <>
      <PageHeader
        title="Comparison"
        subtitle={`${fmtDate(c.period.from)} to ${fmtDate(c.period.to)} · tolerance ${settings.litreTolerance} L · up to ${settings.dateWindowDays} day apart`}
        actions={
          <>
            <form className="flex items-center gap-1.5" method="get">
              <label className="sr-only" htmlFor="from">From</label>
              <input id="from" name="from" type="date" className="input" defaultValue={period.from} />
              <span className="text-slate-400">to</span>
              <label className="sr-only" htmlFor="to">To</label>
              <input id="to" name="to" type="date" className="input" defaultValue={period.to} />
              <input type="hidden" name="view" value={view} />
              {sp.q && <input type="hidden" name="q" value={sp.q} />}
              <button className="btn">Compare</button>
            </form>
            {user.permissions.has("reports.export") && <a className="btn btn-secondary" href={`/api/compare/export?from=${period.from}&to=${period.to}`}>Export Excel</a>}
          </>
        }
      />

      {sp.denied && <div className="notice notice-red">You do not have access to that page ({PERMISSIONS[sp.denied as Permission] ?? sp.denied}).</div>}
      {!c.integrity.ok && <div className="notice notice-red"><b>Self-check failed: do not rely on these figures.</b> {c.integrity.failures.join(" ")}</div>}
      {(tmsCount === 0 || txCount === 0) && (
        <div className="notice notice-amber">{`Missing: ${[tmsCount === 0 && "TMS export", txCount === 0 && "FMS / RPS exports"].filter(Boolean).join(", ")}.`} <Link href="/imports">Import</Link></div>
      )}
      {data.shortenedBy.length > 0 && <div className="notice notice-amber">{`Compared ${c.period.from} to ${c.period.to} (${data.shortenedBy.join(", ")}).`}</div>}
      {data.pendingInvoices > 0 && <div className="notice notice-amber">{`${data.pendingInvoices} invoice(s) in this period await review.`} <Link href="/invoices?status=PENDING">Review</Link></div>}
      {data.newSites.length > 0 && (
        <div className="notice notice-amber">
          <span><b>{`${data.newSites.length} new site${data.newSites.length === 1 ? "" : "s"} to set up:`}</b> {`${data.newSites.slice(0, 6).map((x) => x.name).join(", ")}${data.newSites.length > 6 ? ` +${data.newSites.length - 6}` : ""}`}</span>
          {user.permissions.has("reference.manage") && <Link href="/reference?tab=sites">Set up</Link>}
        </div>
      )}

      <Metrics
        items={[
          { label: "TMS fills matched", value: pct(matchedTms, comparedTms), sub: `${n(matchedTms)} of ${n(comparedTms)} compared`, href: href({ view: "lines", status: "matched" }) },
          { label: "Gaps to explain", value: n(gapLines), tone: gapLines ? "red" : "green", sub: `${n(s.linksByStatus.NOT_IN_TMS)} missing in TMS · ${n(s.linksByStatus.NOT_IN_EXPORTS)} missing in FMS/RPS`, href: href({ view: "lines", status: "gaps" }) },
          { label: "Checks", value: n(checks), tone: checks ? "amber" : "green", sub: checks ? `${n(c.checks.filter((x) => x.unsupported.count).length)} with TMS fills the pump does not have` : "Nothing impossible found", href: href({ view: "checks" }) },
          inv.groups
            ? { label: "Invoiced against dispensed", value: fmtR(inv.amountVariance), tone: inv.amountVariance.isZero() ? "green" : "red", sub: `${n(inv.invoices)} invoices · ${fmtL(inv.invoicedLitres.minus(inv.dispensedLitres))} L`, href: href({ view: "invoices", gstatus: "gaps" }) }
            : { label: "Invoiced against dispensed", value: <span className="text-slate-400">None</span>, sub: "No confirmed invoices in this period", href: "/invoices" },
        ]}
      />

      <Tabs
        active={view}
        tabs={[
          { key: "overview", label: "Overview", href: href({ view: "overview" }) },
          { key: "checks", label: "Checks", count: checks, tone: "amber", href: href({ view: "checks" }) },
          { key: "lines", label: "Lines", count: gapLines, tone: "red", href: href({ view: "lines", status: "gaps" }) },
          { key: "invoices", label: "Invoice groups", count: s.groups.gaps, tone: "red", href: href({ view: "invoices" }) },
          { key: "vehicles", label: "Vehicles", href: href({ view: "vehicles" }) },
          ...(view === "vehicle" && sp.q ? [{ key: "vehicle", label: sp.q.toUpperCase(), href: href({ view: "vehicle", q: sp.q }) }] : []),
        ]}
      />

      {view === "overview" && <Overview data={data} href={href} />}
      {view === "checks" && <ChecksView data={data} sp={sp} href={href} />}
      {view === "lines" && <Lines data={data} sp={sp} href={href} />}
      {view === "invoices" && <Invoices data={data} sp={sp} href={href} />}
      {view === "vehicles" && <Vehicles data={data} href={href} />}
      {view === "vehicle" && <VehicleTimeline data={data} sp={sp} href={href} />}
    </>
  );
}

/* =============================== Overview =============================== */

function Overview({ data, href }: { data: LoadedComparison; href: Href }) {
  const { c } = data;
  const s = c.summary;
  return (
    <>
      <div className="grid grid-cols-1 gap-x-5 xl:grid-cols-5">
        <div className="xl:col-span-3"><GapsChart c={c} href={href} /></div>
        <div className="xl:col-span-2">
          <Card title="Checks" actions={c.checks.length > 0 && <Link className="hover:text-ink" href={href({ view: "checks" })}>{`All ${n(c.checks.length)}`}</Link>} flush>
            {c.checks.length === 0 ? (
              <Empty>No impossible fills in this period.</Empty>
            ) : (
              <ul className="max-h-[214px] divide-y divide-slate-100 overflow-y-auto">
                {[...c.checks].sort((a, b) => b.unsupported.litres.cmp(a.unsupported.litres) || a.from.localeCompare(b.from)).slice(0, 12).map((ch) => (
                  <li key={ch.id}>
                    <Link href={href({ view: "vehicle", q: ch.regKey })} className="block px-4 py-2 transition-colors hover:bg-slate-50">
                      <div className="flex items-baseline justify-between gap-2 text-[13px]">
                        <span className="font-semibold">{ch.registration}</span>
                        <span className="tnum text-xs text-slate-500">{`${fmtDay(ch.date)} ${hm(ch.from)}`}</span>
                      </div>
                      <div className="text-xs text-slate-600">{checkHeadline(ch, c)}</div>
                      {ch.unsupported.count > 0 && <div className="text-xs font-medium text-red-700">{checkConclusion(ch)}</div>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-x-5 xl:grid-cols-2">
        <Step1 data={data} href={href} />
        <Step2 data={data} href={href} />
      </div>

      <div className="grid grid-cols-1 gap-x-5 xl:grid-cols-2">
        <Card title="Fuel split" flush>
          <table className="data">
            <thead><tr><th>Category</th><th className="num">Transactions</th><th className="num">Litres</th><th className="num">Share</th><th className="num">Pump amount</th><th className="num">Invoiced, matching</th></tr></thead>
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
          <Card title="Subcontractors (TMS orders)" flush>
            <div className="max-h-[320px] overflow-auto">
              <table className="data">
                <thead><tr><th>Subcontractor</th><th className="num">Fills</th><th className="num">Litres</th><th className="num">Matched</th><th className="num">Gaps</th><th className="num">Not filled</th><th className="num">Litres ordered, not filled</th></tr></thead>
                <tbody>
                  {c.bySubcontractor.map((r) => {
                    const cnt = (set: Set<LinkStatus>) => sumBy(set, (st) => r.statuses[st]?.count ?? 0);
                    const open = r.statuses.ORDER_OPEN?.count ?? 0;
                    const gaps = cnt(GAP_STATUSES);
                    return (
                      <tr key={r.name || "-"}>
                        <td>{r.name || <span className="text-slate-500">Order not in the export</span>}</td>
                        <td className="num">{n(r.records.count - open)}</td>
                        <td className="num">{fmtL(r.records.litres)}</td>
                        <td className="num">{n(cnt(MATCHED_STATUSES))}</td>
                        <td className="num">{gaps ? <span className="font-semibold text-red-700">{n(gaps)}</span> : <span className="text-slate-400">0</span>}</td>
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
      </div>

      <Card title="Day by day" flush>
        <div className="max-h-[480px] overflow-auto">
          <table className="data">
            <thead>
              <tr>
                <th>Date</th>
                <th className="num">TMS fills</th><th className="num">TMS litres</th>
                <th className="num">Pump fills</th><th className="num">Pump litres</th>
                <th className="num">Gaps</th><th className="num">Checks</th>
                <th className="num">Invoiced litres</th><th className="num">Invoice gaps</th>
              </tr>
            </thead>
            <tbody>
              {c.byDay.map((d) => {
                const dayChecks = c.checks.filter((x) => x.date === d.date).length;
                return (
                  <tr key={d.date}>
                    <td className="whitespace-nowrap"><Link href={href({ view: "lines", status: "all", day: d.date })}>{fmtDay(d.date)}</Link></td>
                    <td className="num">{n(d.tms.count)}</td><td className="num">{fmtL(d.tms.litres)}</td>
                    <td className="num">{n(d.system.count)}</td><td className="num">{fmtL(d.system.litres)}</td>
                    <td className="num">{d.tmsGaps ? <Link className="font-semibold text-red-700" href={href({ view: "lines", status: "gaps", day: d.date })}>{d.tmsGaps}</Link> : <span className="text-slate-400">0</span>}</td>
                    <td className="num">{dayChecks ? <Link className="font-semibold text-amber-700" href={href({ view: "checks", day: d.date })}>{dayChecks}</Link> : <span className="text-slate-400">0</span>}</td>
                    <td className="num">{d.invoiceCovered ? fmtL(d.invoicedLitres) : <span className="text-slate-400">no invoices</span>}</td>
                    <td className="num">{!d.invoiceCovered ? <span className="text-slate-300">—</span> : d.invoiceGaps ? <Link className="font-semibold text-red-700" href={href({ view: "invoices", gstatus: "gaps", day: d.date })}>{d.invoiceGaps}</Link> : <span className="text-slate-400">0</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-x-5 2xl:grid-cols-2">
        <Card title="TMS by station" flush>
          <div className="overflow-auto">
            <table className="data">
              <thead><tr><th>TMS station</th><th>Site</th><th className="num">Fills</th><th className="num">Litres</th><th className="num">Matched</th><th className="num">Gaps</th></tr></thead>
              <tbody>
                {c.byStation.map((r) => {
                  const matched = sumBy(MATCHED_STATUSES, (st) => r.statuses[st]?.count ?? 0);
                  const gaps = sumBy(GAP_STATUSES, (st) => r.statuses[st]?.count ?? 0);
                  return (
                    <tr key={r.station}>
                      <td>{r.station}</td>
                      <td>{r.sites.length ? r.sites.map((x) => data.siteName.get(x) ?? x).join(", ") : <span className="text-slate-400">no FMS/RPS export</span>}</td>
                      <td className="num">{n(r.fills.count)}</td><td className="num">{fmtL(r.fills.litres)}</td>
                      <td className="num">{n(matched)}</td>
                      <td className="num">{gaps ? <span className="font-semibold text-red-700">{n(gaps)}</span> : <span className="text-slate-400">0</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="FMS / RPS by depot" flush>
          <div className="overflow-auto">
            <table className="data">
              <thead><tr><th>Export · depot</th><th className="num">Fills</th><th className="num">Litres</th><th className="num">Matched</th><th className="num">Missing in TMS</th><th className="num">Not tracked</th><th className="num">Invoiced OK</th><th className="num">Invoice gaps</th></tr></thead>
              <tbody>
                {c.bySite.map((r) => {
                  const matched = sumBy(MATCHED_STATUSES, (st) => r.statuses[st]?.count ?? 0);
                  const invGaps = [...INVOICE_GAP_STAGES].reduce((a, st) => a + (r.invoice[st]?.count ?? 0), 0);
                  return (
                    <tr key={`${r.profileCode}|${r.depot}`}>
                      <td>
                        <span className="text-slate-500">{r.profileCode}</span> {r.depot}
                        {!r.siteId ? <Badge tone="red">no site</Badge> : data.newSites.some((x) => x.id === r.siteId) ? <> <Badge tone="amber">new site</Badge></> : null}
                      </td>
                      <td className="num">{n(r.system.count)}</td><td className="num">{fmtL(r.system.litres)}</td>
                      <td className="num">{n(matched)}</td>
                      <td className="num">{r.statuses.NOT_IN_TMS?.count ? <span className="font-semibold text-red-700">{n(r.statuses.NOT_IN_TMS.count)}</span> : <span className="text-slate-400">0</span>}</td>
                      <td className="num">{n(r.statuses.VEHICLE_NOT_IN_TMS?.count ?? 0)}</td>
                      <td className="num">{n(r.invoice.INVOICED?.count ?? 0)}</td>
                      <td className="num">{invGaps ? <span className="font-semibold text-red-700">{n(invGaps)}</span> : <span className="text-slate-400">0</span>}</td>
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

/* =============================== Gaps per day (chart) =============================== */

// Categorical slots 1-3 of the validated chart palette (identity of the gap type, not severity).
const GAP_SERIES: { status: LinkStatus; color: string }[] = [
  { status: "NOT_IN_TMS", color: "#257de0" },
  { status: "NOT_IN_EXPORTS", color: "#f47230" },
  { status: "LITRES_DIFFER", color: "#00b894" },
];

function GapsChart({ c, href }: { c: C; href: Href }) {
  const perDay = new Map(c.byDay.map((d) => [d.date, Object.fromEntries(GAP_SERIES.map((g) => [g.status, 0])) as Record<string, number>]));
  for (const l of c.links) if (GAP_STATUSES.has(l.status)) { const d = perDay.get(l.date); if (d) d[l.status]!++; }
  const totals = [...perDay.values()].map((d) => Object.values(d).reduce((a, b) => a + b, 0));
  const max = Math.max(10, ...totals);
  const top = Math.ceil(max / 10) * 10;
  const days = [...perDay.entries()];
  const every = days.length > 20 ? 5 : days.length > 10 ? 2 : 1;
  return (
    <Card
      title="Gaps per day"
      actions={
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {GAP_SERIES.map((g) => (
            <span key={g.status} className="flex items-center gap-1.5 text-xs text-slate-600">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: g.color }} />
              {LINK_LABEL[g.status]} <span className="tnum text-slate-400">{n(c.summary.linksByStatus[g.status])}</span>
            </span>
          ))}
        </div>
      }
    >
      <div className="flex gap-2">
        <div className="tnum flex h-[200px] flex-col justify-between pb-5 text-right text-[11px] leading-none text-slate-400">
          <span>{top}</span><span>{top / 2}</span><span>0</span>
        </div>
        <div className="relative flex-1">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[180px]">
            {[0, 50, 100].map((p) => <div key={p} className="absolute inset-x-0 border-t border-slate-100" style={{ top: `${p}%` }} />)}
          </div>
          <div className="relative flex h-[200px] items-stretch gap-[3px]">
            {days.map(([date, d], i) => {
              const total = totals[i]!;
              const tip = `${fmtDay(date)}: ${total} gaps\n${GAP_SERIES.map((g) => `${LINK_LABEL[g.status]}: ${d[g.status]}`).join("\n")}`;
              return (
                <Link key={date} href={href({ view: "lines", status: "gaps", day: date })} title={tip} className="group flex min-w-0 flex-1 flex-col">
                  <div className="flex h-[180px] flex-col justify-end rounded-t-[3px] group-hover:bg-slate-50">
                    <div className="flex flex-col-reverse gap-[2px] overflow-hidden rounded-t-[4px]" style={{ height: `${(total / top) * 100}%` }}>
                      {GAP_SERIES.map((g) => d[g.status]! > 0 && <div key={g.status} style={{ flexGrow: d[g.status], background: g.color }} className="min-h-[2px] group-hover:opacity-85" />)}
                    </div>
                  </div>
                  <div className="tnum mt-1.5 h-3.5 text-center text-[10px] leading-none text-slate-400">{i % every === 0 ? Number(date.slice(8)) : ""}</div>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </Card>
  );
}

/* =============================== Step tables =============================== */

const STEP1_ROWS: { title: string; tone: string; statuses: LinkStatus[] }[] = [
  { title: "Matched", tone: "text-green-800", statuses: ["MATCHED", "MATCHED_DATE", "MATCHED_SPLIT"] },
  { title: "Gaps", tone: "text-red-700", statuses: ["LITRES_DIFFER", "NOT_IN_EXPORTS", "NOT_IN_TMS"] },
  { title: "Not compared", tone: "text-slate-500", statuses: ["OTHER_STATION", "VEHICLE_NOT_IN_TMS", "ORDER_OPEN"] },
];
const dash = <span className="text-slate-300">—</span>;

/** Every TMS record and every pump transaction of the period in exactly one row: the columns add up. */
function Step1({ data, href }: { data: LoadedComparison; href: Href }) {
  const s = data.c.summary;
  const cell = (t: { count: number; litres: { toString(): string } }) => (t.count ? <><td className="num">{n(t.count)}</td><td className="num">{fmtL(t.litres)}</td></> : <><td className="num">{dash}</td><td className="num">{dash}</td></>);
  return (
    <Card title="TMS against FMS / RPS" actions={s.stationDiffers > 0 && <Link className="hover:text-ink" href={href({ view: "lines", status: "station" })}>{`${n(s.stationDiffers)} matched at another station`}</Link>} flush>
      <table className="data">
        <thead><tr><th></th><th className="num">TMS</th><th className="num">Litres</th><th className="num">FMS / RPS</th><th className="num">Litres</th></tr></thead>
        <tbody>
          {STEP1_ROWS.map((g) => (
            <Fragment key={g.title}>
              <tr className="group"><td colSpan={5} className={g.tone}>{g.title}</td></tr>
              {g.statuses.filter((st) => st !== "ORDER_OPEN" || s.linksByStatus[st]).map((st) => (
                <tr key={st} title={LINK_HELP[st]}>
                  <td className="pl-5"><Link className={GAP_STATUSES.has(st) && s.linksByStatus[st] ? "font-medium text-red-700" : ""} href={href({ view: "lines", status: st })}>{LINK_LABEL[st]}</Link></td>
                  {cell(s.tmsByStatus[st])}
                  {cell(s.systemByStatus[st])}
                </tr>
              ))}
            </Fragment>
          ))}
          <tr className="total">
            <td>Total</td>
            <td className="num">{n(s.tms.count)}</td><td className="num">{fmtL(s.tms.litres)}</td>
            <td className="num">{n(s.system.count)}</td><td className="num">{fmtL(s.system.litres)}</td>
          </tr>
        </tbody>
      </table>
      {s.tmsOrders.count > 0 && <p className="px-4 pt-2 pb-2 text-xs text-slate-500">{`TMS includes ${n(s.tmsOrders.count)} subcontractor orders.`}</p>}
    </Card>
  );
}

/** Every pump transaction of the period in exactly one invoice result. */
function Step2({ data, href }: { data: LoadedComparison; href: Href }) {
  const s = data.c.summary;
  const inv = s.invoiced;
  return (
    <Card title="FMS / RPS against invoices" actions={s.groups.gaps > 0 && <Link className="hover:text-ink" href={href({ view: "invoices", gstatus: "gaps" })}>{`${n(s.groups.gaps)} group gaps`}</Link>} flush>
      <table className="data">
        <thead><tr><th></th><th className="num">FMS / RPS</th><th className="num">Litres</th></tr></thead>
        <tbody>
          {INVOICE_STAGES.map((st) => (
            <tr key={st}>
              <td><Link className={INVOICE_GAP_STAGES.has(st) && s.systemByInvoice[st].count ? "font-medium text-red-700" : st === "INVOICED" ? "text-green-800" : ""} href={href({ view: "lines", status: "all", inv: st })}>{INVOICE_STAGE_LABEL[st]}</Link></td>
              <td className="num">{s.systemByInvoice[st].count ? n(s.systemByInvoice[st].count) : dash}</td>
              <td className="num">{s.systemByInvoice[st].count ? fmtL(s.systemByInvoice[st].litres) : dash}</td>
            </tr>
          ))}
          <tr className="total"><td>Total</td><td className="num">{n(s.system.count)}</td><td className="num">{fmtL(s.system.litres)}</td></tr>
        </tbody>
      </table>
      <div className="mx-4 mt-3 mb-3 rounded-md bg-slate-50 px-3 py-2.5 text-[13px]">
        {inv.groups === 0 ? (
          <span className="text-slate-500">No confirmed invoices in this period.</span>
        ) : (
          <div className="grid grid-cols-3 gap-3">
            <div><div className="text-xs text-slate-500">{`Invoiced (${n(inv.invoices)} invoices)`}</div><div className="tnum font-medium">{fmtL(inv.invoicedLitres)} L</div></div>
            <div><div className="text-xs text-slate-500">Dispensed, same groups</div><div className="tnum font-medium">{fmtL(inv.dispensedLitres)} L</div></div>
            <div><div className="text-xs text-slate-500">Difference</div><div className="tnum font-medium"><Diff v={inv.invoicedLitres.minus(inv.dispensedLitres)} /> L · <span className={inv.amountVariance.isZero() ? "" : "text-red-700"}>{fmtR(inv.amountVariance)}</span></div></div>
          </div>
        )}
      </div>
    </Card>
  );
}

/* =============================== Checks =============================== */

/** One record as a compact chip: time · place · litres. Red when the other side has no record of it. */
function Chip({ time, place, litres, missing, extra }: { time: string; place: string; litres: { toString(): string }; missing?: boolean; extra?: ReactNode }) {
  return (
    <span className={`tnum inline-flex items-baseline gap-1.5 rounded border px-1.5 py-0.5 text-xs ${missing ? "border-red-200 bg-red-50 text-red-900" : "border-slate-200 bg-white"}`}>
      <span className={missing ? "text-red-700" : "text-slate-500"}>{time}</span>
      <span>{place}</span>
      <span className="font-semibold">{fmtL(litres)}</span>
      {extra}
    </span>
  );
}

function CheckItem({ ch, c, href, showVehicle = true }: { ch: Check; c: C; href: Href; showVehicle?: boolean }) {
  const status = new Map<string, LinkStatus>();
  for (const l of c.links) for (const id of [...l.tmsIds, ...l.systemIds]) status.set(id, l.status);
  const tmsIds = ch.kind === "PUMP_PLACES_APART" ? ch.contextIds : ch.tmsIds;
  const pumpIds = ch.kind === "PUMP_PLACES_APART" ? ch.systemIds : ch.contextIds;
  const tmsChip = (t: TmsRecord, i: number) => (
    <Chip key={t.id} time={t.hasTime ? hm(t.dateTime) : t.date.slice(5)} place={shortStation(t.station)} litres={t.litres} missing={status.get(t.id) === "NOT_IN_EXPORTS"}
      extra={ch.kind === "ODOMETER_DOWN" && ch.odometers ? <span className="text-slate-500">{`${ch.odometers[i]!.toFixed()} km`}</span> : undefined} />
  );
  const pumpChip = (t: FuelTransaction) => <Chip key={t.id} time={hm(t.timestamp)} place={t.depot} litres={t.litres} missing={status.get(t.id) === "NOT_IN_TMS"} />;
  const conclusion = checkConclusion(ch);
  return (
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <CheckBadge kind={ch.kind} />
          {showVehicle && <Link className="text-[13px] font-semibold" href={href({ view: "vehicle", q: ch.regKey })}>{ch.registration}</Link>}
          <span className="tnum text-xs text-slate-500">{`${fmtDay(ch.date)}${ch.kind === "ODOMETER_DOWN" ? "" : `, ${hm(ch.from)} to ${hm(ch.to)}`}`}</span>
        </div>
        {showVehicle && <Link className="text-xs text-slate-500 hover:text-ink" href={href({ view: "vehicle", q: ch.regKey, day: ch.date })}>Timeline</Link>}
      </div>
      <div className="mt-1 text-[13px] font-medium">{checkHeadline(ch, c)}</div>
      <div className="mt-2 grid grid-cols-[3.25rem_1fr] items-baseline gap-x-2 gap-y-1.5">
        <span className="text-xs text-slate-500">TMS</span>
        <div className="flex flex-wrap gap-1.5">{tmsIds.length ? tmsIds.map((id, i) => tmsChip(c.tmsById.get(id)!, i)) : <span className="text-xs text-slate-400">none within 6 h</span>}</div>
        {ch.kind !== "ODOMETER_DOWN" && (
          <>
            <span className="text-xs text-slate-500">Pump</span>
            <div className="flex flex-wrap gap-1.5">{pumpIds.length ? pumpIds.map((id) => pumpChip(c.txById.get(id)!)) : <span className="text-xs text-slate-400">none within 6 h</span>}</div>
          </>
        )}
      </div>
      {conclusion && <div className={`mt-2 text-xs font-medium ${ch.unsupported.count ? "text-red-700" : "text-slate-600"}`}>{conclusion}</div>}
    </div>
  );
}

function ChecksView({ data, sp, href }: { data: LoadedComparison; sp: SP; href: Href }) {
  const { c } = data;
  const kind = (CHECK_KINDS as string[]).includes(sp.kind ?? "") ? (sp.kind as CheckKind) : null;
  const rows = c.checks.filter((x) => (!kind || x.kind === kind) && (!sp.day || x.date === sp.day));
  const chip = (k: CheckKind | null, label: string, count: number) => (
    <Link key={k ?? "all"} href={href({ view: "checks", kind: k ?? undefined, day: sp.day })}
      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors ${kind === k ? "border-brand bg-brand text-white" : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"}`}>
      {label}<span className={`tnum ${kind === k ? "text-white/80" : "text-slate-400"}`}>{count}</span>
    </Link>
  );
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {chip(null, "All", c.checks.filter((x) => !sp.day || x.date === sp.day).length)}
        {CHECK_KINDS.map((k) => chip(k, CHECK_LABEL[k], c.checks.filter((x) => x.kind === k && (!sp.day || x.date === sp.day)).length))}
        {sp.day && <Link className="ml-1 text-xs text-slate-500 underline" href={href({ view: "checks", kind: kind ?? undefined })}>{`${fmtDay(sp.day)} only · show all days`}</Link>}
      </div>
      <Card flush>
        {rows.length === 0 ? <Empty>No checks for this filter.</Empty> : (
          <div className="divide-y divide-slate-100">
            {rows.map((ch) => <CheckItem key={ch.id} ch={ch} c={c} href={href} />)}
          </div>
        )}
      </Card>
    </>
  );
}

/* =============================== Vehicle timeline =============================== */

function VehicleTimeline({ data, sp, href }: { data: LoadedComparison; sp: SP; href: Href }) {
  const { c } = data;
  const q = regKeyOf(sp.q ?? "");
  const v = c.byVehicle.find((x) => x.regKey === q);
  if (!q || !v) {
    return (
      <Card>
        <form method="get" className="flex items-end gap-2">
          <input type="hidden" name="from" value={c.period.from} /><input type="hidden" name="to" value={c.period.to} /><input type="hidden" name="view" value="vehicle" />
          <div><label className="label" htmlFor="q">Registration</label><input id="q" name="q" className="input" defaultValue={sp.q ?? ""} placeholder="DFW514NC" /></div>
          <button className="btn">Show</button>
        </form>
        {q && <p className="mt-3 text-[13px] text-slate-500">{`${sp.q} has no TMS fill or pump record in this period.`}</p>}
      </Card>
    );
  }
  const vChecks = c.checks.filter((x) => x.regKey === q);
  // In TMS order where the line has a timed TMS fill, otherwise by the pump time (so the TMS column reads in sequence).
  const at = (l: CLink) => {
    const t = l.tmsIds.map((id) => c.tmsById.get(id)!).filter((r) => r.hasTime).map((r) => r.dateTime).sort()[0];
    return t ?? [...l.systemIds.map((id) => c.txById.get(id)!.timestamp), ...l.tmsIds.map((id) => c.tmsById.get(id)!.dateTime)].sort()[0]!;
  };
  const links = c.links
    .filter((l) => l.regKey === q && (!sp.day || l.date === sp.day))
    .map((l) => ({ l, at: at(l) }))
    .sort((a, b) => a.at.localeCompare(b.at) || a.l.key.localeCompare(b.l.key));
  const announced = new Set<string>();
  let lastDay = "";
  const multi = (items: ReactNode[]) => items.map((x, i) => <div key={i}>{x}</div>);
  return (
    <>
      <div className="card mb-5 flex flex-wrap items-center gap-x-8 gap-y-3 px-4 py-3.5">
        <div>
          <div className="text-lg leading-tight font-semibold">{v.registration}</div>
          <div className="text-xs text-slate-500">{v.fleetNumber || v.vehicle || "Not in the TMS"}</div>
        </div>
        {[
          ["TMS", `${n(v.tms.count)} fills · ${fmtL(v.tms.litres)} L`],
          ["Pump", `${n(v.system.count)} fills · ${fmtL(v.system.litres)} L`],
        ].map(([k, val]) => <div key={k}><div className="text-xs text-slate-500">{k}</div><div className="tnum text-[13px] font-medium">{val}</div></div>)}
        <div><div className="text-xs text-slate-500">Pump − TMS</div><div className="tnum text-[13px] font-medium"><Diff v={v.difference} /> L</div></div>
        <div><div className="text-xs text-slate-500">Gaps</div><div className={`tnum text-[13px] font-medium ${v.gaps ? "text-red-700" : ""}`}>{v.gaps}</div></div>
        <div><div className="text-xs text-slate-500">Checks</div><div className={`tnum text-[13px] font-medium ${vChecks.length ? "text-amber-700" : ""}`}>{vChecks.length}</div></div>
        {sp.day && <Link className="ml-auto text-xs text-slate-500 underline" href={href({ view: "vehicle", q })}>{`${fmtDay(sp.day)} only · whole period`}</Link>}
      </div>

      <Card flush>
        <div className="max-h-[75vh] overflow-auto">
          <table className="data">
            <thead>
              <tr>
                <th className="w-16">TMS</th><th>Station</th><th className="num">Litres</th>
                <th className="w-16 border-l border-slate-200">Pump</th><th>Depot</th><th className="num">Litres</th>
                <th className="num border-l border-slate-200">Difference</th><th>Result</th><th>Invoice</th>
              </tr>
            </thead>
            <tbody>
              {links.map(({ l }) => {
                const t = l.tmsIds.map((id) => c.tmsById.get(id)!).sort((a, b) => a.dateTime.localeCompare(b.dateTime));
                const x = l.systemIds.map((id) => c.txById.get(id)!).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
                const inCheck = [...l.tmsIds, ...l.systemIds].map((id) => c.checkOf.get(id)).filter((ch): ch is Check => !!ch);
                const fresh = [...new Map(inCheck.filter((ch) => !announced.has(ch.id)).map((ch) => [ch.id, ch])).values()];
                for (const ch of fresh) announced.add(ch.id);
                const dayRow = l.date !== lastDay ? <tr className="group"><td colSpan={9} className="text-slate-500">{fmtDay(l.date)}</td></tr> : null;
                lastDay = l.date;
                const stages = [...new Set(l.systemIds.map((id) => c.txInvoice.get(id)?.stage ?? "NOT_CHECKED"))] as InvoiceStage[];
                return (
                  <Fragment key={l.key}>
                    {dayRow}
                    {fresh.map((ch) => (
                      <tr key={ch.id}>
                        <td colSpan={9} className="border-l-2 border-l-amber-500 bg-amber-50/70">
                          <div className="flex flex-wrap items-baseline gap-x-2.5"><CheckBadge kind={ch.kind} /><span className="font-medium">{checkHeadline(ch, c)}</span><span className={`text-xs ${ch.unsupported.count ? "font-medium text-red-700" : "text-slate-600"}`}>{checkConclusion(ch)}</span></div>
                        </td>
                      </tr>
                    ))}
                    <tr className={inCheck.length ? "[&>td:first-child]:border-l-2 [&>td:first-child]:border-l-amber-500" : ""}>
                      <td className="tnum whitespace-nowrap text-slate-600">{multi(t.map((r) => (r.hasTime ? hm(r.dateTime) : "no time")))}</td>
                      <td>{multi(t.map((r) => (r.order ? `${r.order.subcontractor || "Order"} · ${r.order.number}` : shortStation(r.station))))}</td>
                      <td className="num">{multi(t.map((r) => (r.order && !r.order.transactionRef ? <span className="text-slate-500">ordered {fmtL(r.order.orderedLitres ?? r.litres)}</span> : fmtL(r.litres))))}</td>
                      <td className="tnum border-l border-slate-200 whitespace-nowrap text-slate-600">{multi(x.map((r) => hm(r.timestamp)))}</td>
                      <td>{multi(x.map((r) => r.depot))}</td>
                      <td className="num">{multi(x.map((r) => fmtL(r.litres)))}</td>
                      <td className="num border-l border-slate-200"><Diff v={l.difference} /></td>
                      <td><LinkBadge status={l.status} />{l.dayGap > 0 && <span className="ml-1.5 text-xs text-slate-500">{`${l.dayGap} day apart`}</span>}</td>
                      <td>{x.length ? stages.map((st) => <InvoiceBadge key={st} stage={st} />) : null}</td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

/* =============================== Lines =============================== */

function filterLines(c: C, sp: SP): CLink[] {
  const status = sp.status ?? "gaps";
  const q = regKeyOf(sp.q ?? "");
  return c.links.filter((l) => {
    if (status === "gaps" && !GAP_STATUSES.has(l.status)) return false;
    if (status === "matched" && !MATCHED_STATUSES.has(l.status)) return false;
    if (status === "station" && !l.flags.includes("STATION_DIFFERS")) return false;
    if (status === "orders" && !l.tmsIds.some((id) => c.tmsById.get(id)?.kind === "SUBCONTRACTOR")) return false;
    if (status === "checks" && ![...l.tmsIds, ...l.systemIds].some((id) => c.checkOf.has(id))) return false;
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
    <Card title={`${n(all.length)} lines`} flush>
      <form method="get" className="flex flex-wrap items-end gap-3 px-4 pb-3">
        <input type="hidden" name="from" value={c.period.from} /><input type="hidden" name="to" value={c.period.to} /><input type="hidden" name="view" value="lines" />
        <div>
          <label className="label" htmlFor="status">Result</label>
          <select id="status" name="status" className="input" defaultValue={status}>
            <option value="gaps">Gaps to explain</option>
            <option value="all">All lines</option>
            <option value="matched">All matched</option>
            <option value="station">Matched at another station</option>
            <option value="checks">Part of a check</option>
            <option value="orders">Subcontractor orders</option>
            {LINK_STATUSES.map((st) => <option key={st} value={st}>{LINK_LABEL[st]}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="inv">Invoice</label>
          <select id="inv" name="inv" className="input" defaultValue={sp.inv ?? ""}>
            <option value="">Any</option>
            {INVOICE_STAGES.map((st) => <option key={st} value={st}>{INVOICE_STAGE_LABEL[st]}</option>)}
          </select>
        </div>
        <div><label className="label" htmlFor="day">Day</label><input id="day" name="day" type="date" className="input" defaultValue={sp.day ?? ""} min={c.period.from} max={c.period.to} /></div>
        <div><label className="label" htmlFor="q">Registration</label><input id="q" name="q" className="input w-36" defaultValue={sp.q ?? ""} placeholder="DGY675NC" /></div>
        <button className="btn">Filter</button>
        <Link className="btn btn-secondary" href={href({ view: "lines", status: "all" })}>Clear</Link>
      </form>
      {rows.length === 0 ? <Empty>No lines match this filter.</Empty> : (
        <div className="max-h-[75vh] overflow-auto border-t border-slate-100">
          <table className="data">
            <thead>
              <tr>
                <th>Result</th><th>Date</th><th>Vehicle</th>
                <th className="border-l border-slate-200">TMS time</th><th>Station / order</th><th>Source</th><th className="num">Litres</th>
                <th className="border-l border-slate-200">Pump time</th><th>Depot</th><th>Transaction</th><th className="num">Litres</th>
                <th className="num border-l border-slate-200">Difference</th>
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
                const ch = [...l.tmsIds, ...l.systemIds].map((id) => c.checkOf.get(id)).find(Boolean);
                const multi = (items: ReactNode[]) => items.map((v, i) => <div key={i}>{v}</div>);
                const note = (cls: string, text: string) => <div className={`mt-0.5 text-xs ${cls}`}>{text}</div>;
                return (
                  <tr key={l.key}>
                    <td>
                      <LinkBadge status={l.status} />
                      {ch && <div className="mt-1"><Link href={href({ view: "vehicle", q: l.regKey, day: ch.date })}><CheckBadge kind={ch.kind} /></Link></div>}
                      {l.flags.includes("STATION_DIFFERS") && note("text-amber-700", "station differs")}
                      {l.flags.includes("REG_DIFFERS") && note("text-amber-700", "registration differs")}
                      {l.flags.includes("REF_CONFLICT") && note("text-red-700", "transaction ref ambiguous")}
                      {l.flags.includes("STATION_UNKNOWN") && note("text-amber-700", "no station in TMS")}
                      {l.flags.includes("OPEN_ORDER_NEARBY") && note("text-amber-700", "unfilled order, same vehicle")}
                      {l.dayGap > 0 && note("text-slate-500", `${l.dayGap} day apart`)}
                    </td>
                    <td className="tnum whitespace-nowrap">{l.date}</td>
                    <td>
                      <Link className="font-medium" href={href({ view: "vehicle", q: l.regKey })}>{t[0]?.registration ?? x[0]?.registration}</Link>
                      {t[0]?.fleetNumber && <div className="text-xs text-slate-500">{t[0].fleetNumber}</div>}
                      {!t[0] && x[0]?.vehicle && regKeyOf(x[0].vehicle) !== regKeyOf(x[0].registration) && <div className="text-xs text-slate-500">{x[0].vehicle}</div>}
                    </td>
                    <td className="tnum border-l border-slate-200 whitespace-nowrap">{multi(t.map((r) => (r.hasTime ? r.dateTime.replace("T", " ").slice(0, 16) : r.date)))}</td>
                    <td>{multi(t.map((r) => (r.order ? <>{r.order.subcontractor || "Order"} · {r.order.number}</> : r.station)))}</td>
                    <td className="text-xs text-slate-500">{multi(t.map((r) => r.source))}</td>
                    <td className="num">{multi(t.map((r) => (r.order && !r.order.transactionRef ? <span className="text-slate-500">ordered {fmtL(r.order.orderedLitres ?? r.litres)}</span> : fmtL(r.litres))))}</td>
                    <td className="tnum border-l border-slate-200 whitespace-nowrap">{multi(x.map((r) => r.timestamp.replace("T", " ").slice(0, 16)))}</td>
                    <td>{multi(x.map((r) => <><span className="text-slate-500">{r.profileCode}</span> {r.depot}</>))}</td>
                    <td className="tnum text-xs text-slate-500">{multi(x.map((r) => r.externalId))}</td>
                    <td className="num">{multi(x.map((r) => fmtL(r.litres)))}</td>
                    <td className="num border-l border-slate-200 font-medium"><Diff v={l.difference} /></td>
                    <td>{x.length ? <>{stages.map((st) => <div key={st}><InvoiceBadge stage={st} /></div>)}{invNos.length > 0 && <div className="text-xs text-slate-500">{invNos.join(", ")}</div>}</> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-2.5 text-[13px]">
          <span className="text-slate-500">Page</span>
          {Array.from({ length: pages }, (_, i) => i + 1).map((p) => (
            <Link key={p} className={p === page ? "font-semibold" : "text-slate-500 hover:text-ink"} href={href({ view: "lines", status, inv: sp.inv, day: sp.day, q: sp.q, page: String(p) })}>{p}</Link>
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
  const cov = data.invoiceCoverage;
  // A day with no invoices loaded at all is not "uninvoiced": nothing has been loaded to compare with.
  const shown = (m: (typeof c.invoiceResult.matches)[number]): string => (m.status === "UNINVOICED" && !(cov && m.businessDate >= cov.from && m.businessDate <= cov.to) ? "NO_INVOICES" : m.status);
  const rows = c.invoiceResult.matches.filter((m) => {
    const st = shown(m);
    return (gstatus === "all" || (gstatus === "gaps" ? st !== "MATCHED" && st !== "NO_INVOICES" : st === gstatus)) && (!sp.day || m.businessDate === sp.day);
  });
  const errors = c.invoiceResult.exceptions.filter((e) => e.severity === "ERROR");
  return (
    <>
      <Card title={`${n(rows.length)} groups (day · site · account)`} flush>
        <form method="get" className="flex flex-wrap items-end gap-3 px-4 pb-3">
          <input type="hidden" name="from" value={c.period.from} /><input type="hidden" name="to" value={c.period.to} /><input type="hidden" name="view" value="invoices" />
          <div>
            <label className="label" htmlFor="gstatus">Result</label>
            <select id="gstatus" name="gstatus" className="input" defaultValue={gstatus}>
              <option value="all">All groups</option>
              <option value="gaps">Gaps</option>
              {GROUP_STATUSES.map((st) => <option key={st} value={st}>{GROUP_LABEL[st]}</option>)}
              <option value="NO_INVOICES">No invoices loaded</option>
            </select>
          </div>
          <div><label className="label" htmlFor="gday">Day</label><input id="gday" name="day" type="date" className="input" defaultValue={sp.day ?? ""} min={c.period.from} max={c.period.to} /></div>
          <button className="btn">Filter</button>
        </form>
        {rows.length === 0 ? <Empty>No groups match this filter.</Empty> : (
          <div className="max-h-[75vh] overflow-auto border-t border-slate-100">
            <table className="data">
              <thead>
                <tr>
                  <th>Result</th><th>Date</th><th>Site</th><th>Account</th>
                  <th className="num">Fills</th><th className="num">Litres dispensed</th><th className="num">Price</th><th className="num">Expected</th>
                  <th className="border-l border-slate-200">Invoice</th><th className="num">Litres invoiced</th><th className="num">Price</th><th className="num">Invoiced excl.</th>
                  <th className="num border-l border-slate-200">Litres diff.</th><th className="num">Amount diff.</th><th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.key}>
                    <td>{shown(m) === "NO_INVOICES" ? <Badge tone="gray">No invoices loaded</Badge> : <Badge tone={m.status === "MATCHED" ? "green" : m.status === "UNINVOICED" || m.status === "NO_TRANSACTIONS" ? "amber" : "red"}>{GROUP_LABEL[m.status]}</Badge>}</td>
                    <td className="tnum whitespace-nowrap">{m.businessDate}</td>
                    <td>{data.siteName.get(m.siteId) ?? m.siteId}</td>
                    <td>{data.accountName.get(m.accountId) ?? m.accountId}</td>
                    <td className="num">{m.transactionCount ? <Link href={href({ view: "lines", status: "all", day: m.businessDate })}>{m.transactionCount}</Link> : 0}</td>
                    <td className="num">{fmtL(m.transactionLitres)}</td>
                    <td className="num">{m.transactionUnitPrice ? fmtR(m.transactionUnitPrice) : dash}</td>
                    <td className="num">{m.expectedAmount ? fmtR(m.expectedAmount, m.invoiceId ? m.amountDecimals : 2) : dash}</td>
                    <td className="border-l border-slate-200">{m.invoiceId ? <Link className="font-medium" href={`/invoices/${m.invoiceId}`}>{m.invoiceNumber}</Link> : <span className="text-slate-400">none</span>}</td>
                    <td className="num">{m.invoiceQuantity ? fmtL(m.invoiceQuantity) : dash}</td>
                    <td className="num">{m.invoiceUnitPrice ? fmtR(m.invoiceUnitPrice) : dash}</td>
                    <td className="num">{m.invoiceExclTotal ? fmtR(m.invoiceExclTotal, m.amountDecimals) : dash}</td>
                    <td className="num border-l border-slate-200"><Diff v={m.litreVariance} /></td>
                    <td className="num">{m.amountVariance ? <span className={m.amountVariance.isZero() ? "" : "text-red-700"}>{fmtR(m.amountVariance, m.amountDecimals)}</span> : dash}</td>
                    <td className="max-w-md text-xs text-slate-600">{m.diagnostics.map((d) => d.message).join(" ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {errors.length > 0 && (
        <Card title={`Other invoice findings (${errors.length})`}>
          <ul className="space-y-1.5 text-[13px]">
            {errors.map((e, i) => <li key={i} className="flex gap-2"><Badge tone="red">{e.code.replaceAll("_", " ").toLowerCase()}</Badge><span>{e.message}</span></li>)}
          </ul>
        </Card>
      )}
    </>
  );
}

/* =============================== Vehicles =============================== */

function Vehicles({ data, href }: { data: LoadedComparison; href: Href }) {
  const { c } = data;
  const checksOf = new Map<string, number>();
  for (const ch of c.checks) checksOf.set(ch.regKey, (checksOf.get(ch.regKey) ?? 0) + 1);
  const rows = [...c.byVehicle].sort((a, b) => (checksOf.get(b.regKey) ?? 0) - (checksOf.get(a.regKey) ?? 0) || b.gaps - a.gaps || b.difference.abs().cmp(a.difference.abs()));
  return (
    <Card title={`${n(rows.length)} vehicles`} flush>
      <div className="max-h-[75vh] overflow-auto">
        <table className="data">
          <thead>
            <tr>
              <th>Registration</th><th>Fleet # / vehicle</th>
              <th className="num">TMS fills</th><th className="num">TMS litres</th>
              <th className="num">Pump fills</th><th className="num">Pump litres</th>
              <th className="num">Pump − TMS</th><th className="num">Gaps</th><th className="num">Checks</th><th>Results</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => {
              const k = checksOf.get(v.regKey) ?? 0;
              return (
                <tr key={v.regKey}>
                  <td><Link className="font-medium" href={href({ view: "vehicle", q: v.regKey })}>{v.registration}</Link></td>
                  <td className="text-slate-600">{v.fleetNumber || <span className="text-slate-400">{v.vehicle}</span>}</td>
                  <td className="num">{n(v.tms.count)}</td><td className="num">{fmtL(v.tms.litres)}</td>
                  <td className="num">{n(v.system.count)}</td><td className="num">{fmtL(v.system.litres)}</td>
                  <td className="num"><Diff v={v.difference} /></td>
                  <td className="num">{v.gaps ? <span className="font-semibold text-red-700">{v.gaps}</span> : <span className="text-slate-400">0</span>}</td>
                  <td className="num">{k ? <span className="font-semibold text-amber-700">{k}</span> : <span className="text-slate-400">0</span>}</td>
                  <td className="text-xs text-slate-600">
                    {LINK_STATUSES.filter((st) => v.statuses[st]).map((st, i) => (
                      <Fragment key={st}>{i > 0 && " · "}<span className={GAP_STATUSES.has(st) ? "text-red-700" : ""}>{`${LINK_LABEL[st]} ${v.statuses[st]}`}</span></Fragment>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
