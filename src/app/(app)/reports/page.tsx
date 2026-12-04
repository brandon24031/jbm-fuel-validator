import Link from "next/link";
import { requirePagePermission } from "@/lib/server/auth";
import { Card, PageHeader, Stat, StatusBadge, Empty, Badge, fmtL, fmtR } from "@/components/ui";
import { defaultReportParams, loadReport } from "@/lib/server/reports/data";
import { UNCATEGORISED } from "@/lib/reconcile/categorize";
import { SERIES, SplitChart, UNCAT_COLOR } from "./SplitChart";

const monthName = (m: string) => (m === "Total" ? "Total" : new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-ZA", { month: "long", year: "numeric", timeZone: "UTC" }));
const pct = (n: number, of: number) => (of ? `${((n / of) * 100).toFixed(1)}%` : "—");
const tone = (v: { isZero(): boolean; isNegative(): boolean }) => (v.isZero() ? "" : v.isNegative() ? "text-red-700" : "text-amber-700");

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; provisional?: string }> }) {
  const user = await requirePagePermission("reports.view");
  const params = await defaultReportParams(await searchParams);
  const r = await loadReport(params);
  const cats = r.categories.map((c, i) => ({ ...c, color: c.id === UNCATEGORISED ? UNCAT_COLOR : SERIES[i % SERIES.length]! }));
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  const shownCats = cats.filter((c) => c.id !== UNCATEGORISED || r.split.total.cells[UNCATEGORISED]?.litres.isZero() === false);
  const qs = new URLSearchParams({ from: params.from, to: params.to, ...(params.provisional ? { provisional: "1" } : {}) }).toString();
  const c = r.coverage;
  const nothing = r.split.total.total.transactionCount === 0 && r.spend.length === 0;

  return (
    <>
      <PageHeader
        title="Reports"
        subtitle="Built only from saved validation batch results: approved batches, plus batches still in review if you include them. Fuel no batch has checked is not in these figures."
        actions={user.permissions.has("reports.export") ? <a className="btn" href={`/api/reports/export?${qs}`}>Export Excel</a> : undefined}
      />

      <form className="card mb-4 flex flex-wrap items-end gap-3 px-4 py-3" method="get">
        <div><label className="label" htmlFor="from">From month</label><input id="from" name="from" type="month" className="input" defaultValue={params.from} /></div>
        <div><label className="label" htmlFor="to">To month</label><input id="to" name="to" type="month" className="input" defaultValue={params.to} /></div>
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="provisional" value="1" defaultChecked={params.provisional} /> Include batches still in review (provisional)</label>
        <button className="btn">Show</button>
      </form>

      {r.hasProvisional && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          <b>Provisional.</b> These figures include batches that are not approved yet (marked *). They can still change: an invoice may be corrected or an exception resolved differently.
        </div>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Transactions dated in the period" value={c.transactions.toLocaleString("en-ZA")} />
        <Stat label="In approved batches" value={`${c.approved.toLocaleString("en-ZA")} (${pct(c.approved, c.transactions)})`} tone={c.transactions && c.approved === c.transactions ? "green" : undefined} />
        <Stat label="In batches still in review" value={`${c.provisional.toLocaleString("en-ZA")} (${pct(c.provisional, c.transactions)})`} tone={c.provisional ? "amber" : undefined} />
        <Stat label="Not in any batch yet" value={`${c.notInBatch.toLocaleString("en-ZA")} (${pct(c.notInBatch, c.transactions)})`} tone={c.notInBatch ? "red" : undefined} />
      </div>
      {(c.notInBatch > 0 || c.approvedExcluded > 0 || c.approvedHeld > 0) && (
        <p className="-mt-2 mb-4 text-xs text-slate-600">
          {c.notInBatch > 0 && <>Transactions not in {params.provisional ? "any batch" : "an approved batch"} fall on {c.notInBatchDates.length} day(s) ({c.notInBatchDates[0]} → {c.notInBatchDates.at(-1)}): <Link className="underline" href="/batches/new">run a batch</Link> for them. </>}
          {c.approvedExcluded > 0 && <>{c.approvedExcluded} transaction(s) in approved batches were excluded by a depot rule. </>}
          {c.approvedHeld > 0 && <>{c.approvedHeld} were held as exceptions (accepted with a note) and are not in the fuel split.</>}
        </p>
      )}

      {nothing ? (
        <Card><Empty>No {params.provisional ? "" : "approved "}batch results for {monthName(params.from)} → {monthName(params.to)}. {params.provisional ? "" : "Tick “Include batches still in review” to see provisional figures."}</Empty></Card>
      ) : (
        <>
          <Card title="Fuel split by month">
            <SplitChart rows={r.split.rows} categories={shownCats} />
            <div className="mt-4 overflow-x-auto">
              <table className="data">
                <thead>
                  <tr><th rowSpan={2}>Month</th>{shownCats.map((k) => <th key={k.id} colSpan={2} className="text-center">{k.name}</th>)}<th colSpan={2} className="text-center">Total</th></tr>
                  <tr>{[...shownCats, { id: "total" }].map((k) => [<th key={k.id + "l"} className="num">Litres</th>, <th key={k.id + "a"} className="num">Amount</th>])}</tr>
                </thead>
                <tbody>
                  {[...r.split.rows, r.split.total].map((row) => (
                    <tr key={row.month} className={row.month === "Total" ? "font-semibold" : ""}>
                      <td>{monthName(row.month)}{row.provisional && row.month !== "Total" ? " *" : ""}</td>
                      {shownCats.map((k) => [<td key={k.id + "l"} className="num">{fmtL(row.cells[k.id]?.litres)}</td>, <td key={k.id + "a"} className="num">{fmtR(row.cells[k.id]?.amount)}</td>])}
                      <td className="num">{fmtL(row.total.litres)}</td><td className="num">{fmtR(row.total.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-slate-500">Amount = litres × contract price (excl. VAT), split by category exactly as in each batch.</p>
          </Card>

          <Card title="Spend by supplier and site">
            <div className="overflow-x-auto">
              <table className="data">
                <thead><tr><th>Supplier</th><th>Site</th><th className="num">Transactions</th><th className="num">Litres dispensed</th><th className="num">At contract price</th><th className="num">Invoices</th><th className="num">Litres invoiced</th><th className="num">Invoiced excl. VAT</th><th className="num">Invoiced incl. VAT</th><th className="num">Invoiced − at contract price</th><th className="num">Litres not invoiced</th></tr></thead>
                <tbody>
                  {r.spend.map((s) => (
                    <tr key={s.supplierId + s.siteId}>
                      <td>{s.supplierName}</td><td>{s.siteName}</td><td className="num">{s.transactions}</td><td className="num">{fmtL(s.litres)}</td><td className="num">{fmtR(s.expectedAmount)}</td>
                      <td className="num">{s.invoices}</td><td className="num">{fmtL(s.invoicedQuantity)}</td><td className="num">{fmtR(s.invoicedExcl)}</td><td className="num">{fmtR(s.invoicedIncl)}</td>
                      <td className={`num ${tone(s.amountVariance)}`}>{fmtR(s.amountVariance)}</td><td className={`num ${s.uninvoicedLitres.isZero() ? "" : "text-amber-700"}`}>{fmtL(s.uninvoicedLitres)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="Variances by month">
            <p className="mb-2 text-xs text-slate-500">Net figures are worked out the same way as on a batch: everything invoiced minus everything dispensed, so fuel not invoiced yet counts as negative.</p>
            <div className="overflow-x-auto">
              <table className="data">
                <thead><tr><th>Month</th><th className="num">Groups</th><th className="num">Matched</th><th className="num">Price variance</th><th className="num">Quantity variance</th><th className="num">Amount variance</th><th className="num">Not invoiced</th><th className="num">Invoiced, no fuel</th><th className="num">Net litres (invoiced − dispensed, all groups)</th><th className="num">Net amount (invoiced − at contract price, all groups)</th></tr></thead>
                <tbody>
                  {r.variances.map((v) => (
                    <tr key={v.month}>
                      <td>{monthName(v.month)}{v.provisional ? " *" : ""}</td><td className="num">{v.groups}</td><td className="num">{v.matched}</td>
                      <td className="num">{v.priceVariance}</td><td className="num">{v.qtyVariance}</td><td className="num">{v.amountVariance}</td><td className="num">{v.uninvoiced}</td><td className="num">{v.noTransactions}</td>
                      <td className={`num ${tone(v.netLitreVariance)}`}>{fmtL(v.netLitreVariance)}</td><td className={`num ${tone(v.netAmountVariance)}`}>{fmtR(v.netAmountVariance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {r.largest.length > 0 && (
              <>
                <div className="label mt-4">Largest variances in the period</div>
                <div className="overflow-x-auto">
                  <table className="data">
                    <thead><tr><th>Date</th><th>Site</th><th>Account</th><th>Outcome</th><th>Invoice</th><th className="num">Litres (invoiced − dispensed)</th><th className="num">Amount (invoiced − contract)</th><th>Batch</th></tr></thead>
                    <tbody>
                      {r.largest.map((m) => (
                        <tr key={m.key}>
                          <td className="whitespace-nowrap">{m.businessDate}</td><td>{m.siteName}</td><td>{m.accountName}</td><td><StatusBadge status={m.status} /></td><td>{m.invoiceNumber ?? "—"}</td>
                          <td className="num">{fmtL(m.litreVariance)}</td><td className="num">{fmtR(m.amountVariance)}</td>
                          <td><Link className="underline" href={`/batches/${m.batchId}`}>#{m.batchNumber}</Link>{m.provisional && <> <Badge tone="amber">in review</Badge></>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </Card>

          <Card title={`Fuel per vehicle (${r.vehicles.length})`}>
            <div className="max-h-[32rem] overflow-auto">
              <table className="data">
                <thead><tr><th>Registration</th><th>Vehicle / unit (as exported)</th><th>Fleet group</th><th>Category</th><th className="num">Fills</th><th className="num">Litres</th><th className="num">Average fill</th><th className="num">Amount charged</th><th>First</th><th>Last</th></tr></thead>
                <tbody>
                  {r.vehicles.map((v) => (
                    <tr key={`${v.fleetGroup}|${v.registration}`}>
                      <td>{v.registration}{v.provisional ? " *" : ""}</td><td>{v.units.join(", ") || "—"}</td><td>{v.fleetGroup ?? "—"}</td><td>{v.categoryId ? catName.get(v.categoryId) ?? v.categoryId : "Several"}</td>
                      <td className="num">{v.fills}</td><td className="num">{fmtL(v.litres)}</td><td className="num">{fmtL(v.averageFill)}</td><td className="num">{fmtR(v.amount)}</td><td className="whitespace-nowrap">{v.first}</td><td className="whitespace-nowrap">{v.last}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-slate-500">Matched transactions only, one row per fleet group and registration (the vehicle / unit name when a row has no registration). Amount charged = the amount on the fuel export.</p>
          </Card>

          <Card title="Batches these figures come from">
            <table className="data">
              <thead><tr><th>Batch</th><th>Name</th><th>Period</th><th>Status</th><th>Approved</th></tr></thead>
              <tbody>
                {r.batches.map((b) => (
                  <tr key={b.id}>
                    <td><Link className="underline" href={`/batches/${b.id}`}>#{b.number}</Link> v{b.version}</td><td>{b.name}</td><td>{b.periodFrom} → {b.periodTo}</td><td><StatusBadge status={b.status} /></td>
                    <td>{b.approvedBy ? `${b.approvedBy}, ${b.approvedAt?.toLocaleDateString("en-ZA")}` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-slate-500">Where batches overlap, each day/site/account group and each transaction is counted once: from the most recently approved batch, otherwise the most recent batch in review.</p>
          </Card>
        </>
      )}
    </>
  );
}
