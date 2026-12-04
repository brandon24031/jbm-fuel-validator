import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader, dt, fmtL, fmtR, StatusBadge } from "@/components/ui";

export default async function ImportDetail({ params }: { params: Promise<{ id: string }> }) {
  await requirePagePermission("reports.view");
  const { id } = await params;
  const f = await prisma.importFile.findUnique({ where: { id } });
  if (!f || f.kind !== "TRANSACTIONS") notFound();
  const txns = await prisma.fuelTransaction.findMany({ where: { importFileId: id }, orderBy: [{ timestamp: "asc" }, { externalId: "asc" }] });
  const batches = await prisma.batchTransaction.findMany({ where: { transactionId: { in: txns.map((t) => t.id) } }, distinct: ["batchId"], select: { batch: { select: { id: true, number: true, version: true, status: true } } } });
  const issues = f.issues as { row: number; severity: string; code: string; message: string }[];
  return (
    <>
      <PageHeader
        title={f.originalName}
        subtitle={<>Export {f.profileCode} · fleet group {f.fleetGroup ?? "per row"} · uploaded by {f.uploadedBy}, {dt(f.uploadedAt)} · SHA-256 <span className="font-mono text-xs">{f.sha256}</span></>}
        actions={<a className="btn btn-secondary" href={`/api/files/${f.id}?download`}>Download original</a>}
      />
      {batches.length > 0 && (
        <Card title="Used in batches">
          <div className="flex flex-wrap gap-3 text-sm">
            {batches.map(({ batch: b }) => <Link key={b.id} href={`/batches/${b.id}`} className="underline">#{b.number} v{b.version} <StatusBadge status={b.status} /></Link>)}
          </div>
        </Card>
      )}
      {issues.length > 0 && (
        <Card title={`Import notes (${issues.length})`}>
          <ul className="max-h-60 list-disc overflow-auto pl-5 text-xs">
            {issues.map((x, i) => <li key={i}>{x.row ? `Row ${x.row}: ` : ""}<StatusBadge status={x.severity} /> [{x.code}] {x.message}</li>)}
          </ul>
        </Card>
      )}
      <Card title={`Transactions stored from this file (${txns.length})`}>
        <div className="max-h-[70vh] overflow-auto">
          <table className="data">
            <thead><tr><th>Row</th><th>Transaction #</th><th>Business date</th><th>Timestamp</th><th>Depot</th><th>Registration</th><th>Vehicle</th><th>Fleet group</th><th className="num">Litres</th><th className="num">Price</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {txns.map((t) => (
                <tr key={t.id}>
                  <td>{t.sourceRow}</td><td>{t.externalId}</td><td>{t.businessDate}</td><td>{t.timestamp.replace("T", " ")}</td><td>{t.depot}</td>
                  <td>{t.registration}</td><td>{t.vehicle}</td><td>{t.fleetGroup}</td>
                  <td className="num">{fmtL(t.litres)}</td><td className="num">{fmtR(t.unitPrice, 2)}</td><td className="num">{fmtR(t.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
