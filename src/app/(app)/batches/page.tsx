import Link from "next/link";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader, StatusBadge, dt, Empty, fmtL, fmtR } from "@/components/ui";

export default async function BatchesPage() {
  const user = await requirePagePermission("reports.view");
  const batches = await prisma.validationBatch.findMany({ orderBy: { runAt: "desc" }, take: 300 });
  return (
    <>
      <PageHeader title="Validation batches" actions={user.permissions.has("batches.run") && <Link href="/batches/new" className="btn">Run a new batch</Link>} />
      <Card>
        {batches.length === 0 ? <Empty>No batches yet.</Empty> : (
          <table className="data">
            <thead><tr><th>#</th><th>Name</th><th>Period</th><th>Status</th><th>Integrity</th><th className="num">Matched</th><th className="num">Variances</th><th className="num">No invoice</th><th className="num">No transactions</th><th className="num">Invoiced L</th><th className="num">Net variance R</th><th>Run</th><th>Approved</th></tr></thead>
            <tbody>
              {batches.map((b) => {
                const t = b.totals as Record<string, string | number>;
                return (
                  <tr key={b.id}>
                    <td><Link className="underline" href={`/batches/${b.id}`}>{b.number}</Link> v{b.version}</td>
                    <td>{b.name}</td>
                    <td>{b.periodFrom} → {b.periodTo}</td>
                    <td><StatusBadge status={b.status} /></td>
                    <td><StatusBadge status={b.integrityOk ? "PASSED" : "FAILED"} /></td>
                    <td className="num">{t.matched}</td><td className="num">{t.variances}</td><td className="num">{t.uninvoiced}</td><td className="num">{t.noTransactions}</td>
                    <td className="num">{fmtL(t.invoicedQuantity)}</td><td className="num">{fmtR(t.netAmountVariance, 4)}</td>
                    <td>{b.runBy}, {dt(b.runAt)}</td>
                    <td>{b.approvedBy ? `${b.approvedBy}, ${dt(b.approvedAt)}` : "—"}</td>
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
