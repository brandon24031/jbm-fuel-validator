import Link from "next/link";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader, dt, Empty, Badge } from "@/components/ui";
import { TransactionUpload } from "./TransactionUpload";

export default async function ImportsPage() {
  const user = await requirePagePermission("reports.view");
  const files = await prisma.importFile.findMany({ where: { kind: { in: ["TRANSACTIONS", "TMS"] } }, orderBy: { uploadedAt: "desc" }, take: 200 });
  const ranges = await prisma.fuelTransaction.groupBy({ by: ["importFileId"], _min: { businessDate: true }, _max: { businessDate: true }, where: { importFileId: { in: files.map((f) => f.id) } } });
  const tmsRanges = await prisma.tmsRecord.groupBy({ by: ["importFileId"], _min: { date: true }, _max: { date: true }, where: { importFileId: { in: files.filter((f) => f.kind === "TMS").map((f) => f.id) } } });
  const range = new Map([...ranges.map((r) => [r.importFileId, `${r._min.businessDate} → ${r._max.businessDate}`] as const), ...tmsRanges.map((r) => [r.importFileId, `${r._min.date} → ${r._max.date}`] as const)]);
  const accounts = await prisma.fleetAccount.findMany({ orderBy: { code: "asc" } });
  const [tmsCov, txCov] = await Promise.all([
    prisma.tmsRecord.groupBy({ by: ["kind"], _min: { date: true }, _max: { date: true }, _count: true, orderBy: { kind: "asc" } }),
    prisma.fuelTransaction.groupBy({ by: ["profileCode"], _min: { businessDate: true }, _max: { businessDate: true }, _count: true, orderBy: { profileCode: "asc" } }),
  ]);
  const loaded = [
    ...tmsCov.map((x) => ({ source: x.kind === "SUBCONTRACTOR" ? "TMS subcontractor orders" : "TMS fills", from: x._min.date, to: x._max.date, count: x._count })),
    ...txCov.map((x) => ({ source: `${x.profileCode} transactions`, from: x._min.businessDate, to: x._max.businessDate, count: x._count })),
  ];
  return (
    <>
      <PageHeader title="Imports" />
      {user.permissions.has("imports.upload") && (
        <Card title="Import exports">
          <TransactionUpload fleetGroups={accounts.map((a) => a.code)} />
        </Card>
      )}
      <Card title="What is loaded">
        <table className="data">
          <thead><tr><th>Source</th><th>From</th><th>To</th><th className="num">Records</th></tr></thead>
          <tbody>
            {loaded.map((x) => (
              <tr key={x.source}><td>{x.source}</td><td>{x.from ?? "—"}</td><td>{x.to ?? "—"}</td><td className="num">{x.count.toLocaleString("en-ZA")}</td></tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-slate-500">Next: <Link className="underline" href="/invoices">invoices</Link>, then the <Link className="underline" href="/">Comparison</Link>.</p>
      </Card>
      <Card title="Import history">
        {files.length === 0 ? <Empty>No exports imported yet.</Empty> : (
          <table className="data">
            <thead><tr><th>File</th><th>Export</th><th>Fleet group</th><th>Dates</th><th className="num">Rows</th><th className="num">New</th><th className="num">Already imported / replaced</th><th className="num">Skipped</th><th>Warnings</th><th>Uploaded</th></tr></thead>
            <tbody>
              {files.map((f) => {
                const warnings = (f.issues as { severity: string }[]).filter((i) => i.severity !== "INFO").length;
                return (
                  <tr key={f.id}>
                    <td><Link className="underline" href={`/imports/${f.id}`}>{f.originalName}</Link></td>
                    <td>{f.profileCode === "TMS_ORDERS" ? "TMS orders" : f.kind === "TMS" ? "TMS" : f.profileCode}</td>
                    <td>{f.kind === "TMS" ? "—" : (f.fleetGroup ?? "per row")}</td>
                    <td className="tnum whitespace-nowrap">{range.get(f.id) ?? (f.kind === "TMS" ? "replaced" : "—")}</td>
                    <td className="num">{f.rowCount}</td>
                    <td className="num">{f.insertedCount}</td>
                    <td className="num">{f.duplicateCount}</td>
                    <td className="num">{f.skippedCount}</td>
                    <td>{warnings ? <Badge tone="amber">{warnings}</Badge> : "—"}</td>
                    <td>{f.uploadedBy}, {dt(f.uploadedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
