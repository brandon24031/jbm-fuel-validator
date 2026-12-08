import { requirePagePermission } from "@/lib/server/auth";
import { comparePeriod, loadComparison } from "@/lib/server/compare";
import { Card, PageHeader } from "@/components/ui";
import { REPORT_KINDS, REPORTS } from "@/lib/reports/catalogue";

const fmtDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const user = await requirePagePermission("reports.view");
  const period = await comparePeriod(await searchParams);
  const { c, shortenedBy, pendingInvoices } = await loadComparison(period.from, period.to);
  const canExport = user.permissions.has("reports.export");
  const q = `from=${period.from}&to=${period.to}`;
  return (
    <>
      <PageHeader
        title="Reports"
        subtitle={`${fmtDate(c.period.from)} to ${fmtDate(c.period.to)}`}
        actions={
          <form className="flex items-center gap-1.5" method="get">
            <label className="sr-only" htmlFor="from">From</label>
            <input id="from" name="from" type="date" className="input" defaultValue={period.from} />
            <span className="text-slate-400">to</span>
            <label className="sr-only" htmlFor="to">To</label>
            <input id="to" name="to" type="date" className="input" defaultValue={period.to} />
            <button className="btn">Apply</button>
          </form>
        }
      />
      {!c.integrity.ok && <div className="notice notice-red"><b>Self-check failed: do not rely on these figures.</b> {c.integrity.failures.join(" ")}</div>}
      {shortenedBy.length > 0 && <div className="notice notice-amber">{`Compared ${c.period.from} to ${c.period.to} (${shortenedBy.join(", ")}).`}</div>}
      {pendingInvoices > 0 && <div className="notice notice-amber">{`${pendingInvoices} invoice(s) in this period await review and are not included.`}</div>}
      {!canExport && <div className="notice notice-amber">Your role cannot download reports.</div>}
      <Card flush>
        <table className="data">
          <thead><tr><th>Report</th><th>Sheets</th><th /></tr></thead>
          <tbody>
            {REPORT_KINDS.map((k) => (
              <tr key={k}>
                <td className="font-medium whitespace-nowrap">{REPORTS[k].title}</td>
                <td className="text-slate-500">{REPORTS[k].sheets}</td>
                <td className="text-right">{canExport && <a className="btn btn-secondary" href={`/api/reports/${k}?${q}`}>Excel</a>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
