import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader } from "@/components/ui";
import { runBatchAction } from "@/app/actions/batches";

export default async function NewBatchPage() {
  await requirePagePermission("batches.run");
  const [suppliers, sites, range] = await Promise.all([
    prisma.supplier.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    prisma.site.findMany({ where: { active: true }, orderBy: { name: "asc" }, include: { supplier: true } }),
    prisma.invoice.aggregate({ where: { reviewStatus: "CONFIRMED" }, _min: { date: true }, _max: { date: true } }),
  ]);
  return (
    <>
      <PageHeader title="Run a validation batch" subtitle="Reconciles confirmed invoices against imported transactions for the period. The result is stored and can be re-run as a new version." />
      <Card>
        <form action={runBatchAction} className="max-w-2xl space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="md:col-span-3"><label className="label">Name</label><input name="name" className="input w-full" placeholder="e.g. November 2026 week 4" /></div>
            <div><label className="label">Period from</label><input type="date" name="from" className="input w-full" defaultValue={range._min.date ?? ""} required /></div>
            <div><label className="label">Period to</label><input type="date" name="to" className="input w-full" defaultValue={range._max.date ?? ""} required /></div>
          </div>
          <fieldset>
            <legend className="label">Suppliers (none ticked = all)</legend>
            <div className="flex flex-wrap gap-4 text-sm">{suppliers.map((s) => <label key={s.id} className="flex items-center gap-1.5"><input type="checkbox" name="supplierIds" value={s.id} /> {s.name}</label>)}</div>
          </fieldset>
          <fieldset>
            <legend className="label">Sites (none ticked = all)</legend>
            <div className="flex flex-wrap gap-4 text-sm">{sites.map((s) => <label key={s.id} className="flex items-center gap-1.5"><input type="checkbox" name="siteIds" value={s.id} /> {s.name} <span className="text-slate-500">({s.supplier.name})</span></label>)}</div>
          </fieldset>
          <button className="btn">Run batch</button>
        </form>
      </Card>
    </>
  );
}
