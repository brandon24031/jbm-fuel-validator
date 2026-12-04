import Link from "next/link";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader, Stat, StatusBadge, dt, Empty } from "@/components/ui";
import { PERMISSIONS, type Permission } from "@/lib/permissions";

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ denied?: string }> }) {
  await requirePagePermission("reports.view");
  const { denied } = await searchParams;
  const [txCount, lastTx, pending, confirmed, failures, batches, inReview] = await Promise.all([
    prisma.fuelTransaction.count(),
    prisma.fuelTransaction.aggregate({ _max: { businessDate: true }, _min: { businessDate: true } }),
    prisma.invoice.count({ where: { reviewStatus: "PENDING" } }),
    prisma.invoice.aggregate({ where: { reviewStatus: "CONFIRMED" }, _count: true, _max: { date: true } }),
    prisma.invoicePageFailure.count({ where: { resolved: false } }),
    prisma.validationBatch.findMany({ orderBy: { runAt: "desc" }, take: 8 }),
    prisma.validationBatch.count({ where: { status: "IN_REVIEW" } }),
  ]);
  return (
    <>
      <PageHeader title="Dashboard" />
      {denied && (
        <div className="mb-4 rounded-md border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900">
          You do not have access to that page ({PERMISSIONS[denied as Permission] ?? denied}).
        </div>
      )}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Transactions imported" value={txCount.toLocaleString("en-ZA")} />
        <Stat label="Transaction dates" value={lastTx._min.businessDate ? `${lastTx._min.businessDate} → ${lastTx._max.businessDate}` : "—"} />
        <Stat label="Confirmed invoices" value={`${confirmed._count}${confirmed._max.date ? ` (to ${confirmed._max.date})` : ""}`} />
        <Stat label="Invoices awaiting review" value={pending} tone={pending ? "amber" : undefined} />
        <Stat label="Unreadable invoice pages" value={failures} tone={failures ? "red" : undefined} />
      </div>
      <Card title={`Recent validation batches${inReview ? ` · ${inReview} in review` : ""}`} actions={<Link href="/batches" className="text-sm underline">All batches</Link>}>
        {batches.length === 0 ? (
          <Empty>No batches yet. Import transactions and invoices, then <Link href="/batches/new" className="underline">run a batch</Link>.</Empty>
        ) : (
          <table className="data">
            <thead><tr><th>#</th><th>Name</th><th>Period</th><th>Status</th><th>Integrity</th><th>Run</th></tr></thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id}>
                  <td><Link className="underline" href={`/batches/${b.id}`}>{b.number}</Link> v{b.version}</td>
                  <td>{b.name}</td>
                  <td>{b.periodFrom} → {b.periodTo}</td>
                  <td><StatusBadge status={b.status} /></td>
                  <td><StatusBadge status={b.integrityOk ? "PASSED" : "FAILED"} /></td>
                  <td>{b.runBy}, {dt(b.runAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
