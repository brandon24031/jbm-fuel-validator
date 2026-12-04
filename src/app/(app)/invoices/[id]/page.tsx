import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { loadReferenceData } from "@/lib/server/reference";
import { invoiceToDomain } from "@/lib/server/convert";
import { resolveInvoice } from "@/lib/reconcile/resolve";
import { checkInvoiceArithmetic } from "@/lib/ingest/invoice/checks";
import { Card, PageHeader, dt, StatusBadge, fmtL, fmtR, fmtNum, Badge } from "@/components/ui";
import { reviewInvoiceAction, rerunCrossCheckAction } from "@/app/actions/invoices";
import { suggestInvoiceSetupAction } from "@/app/actions/assist";
import { getSetting } from "@/lib/server/settings";
import type { CrossCheckRecord } from "@/lib/server/crosscheck";

export default async function InvoiceDetail({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePagePermission("reports.view");
  const { id } = await params;
  const inv = await prisma.invoice.findUnique({ where: { id }, include: { lines: { orderBy: { lineNo: "asc" } }, importFile: true } });
  if (!inv) notFound();
  const domain = invoiceToDomain(inv);
  const ref = await loadReferenceData();
  const res = resolveInvoice(domain, ref);
  const arithmetic = checkInvoiceArithmetic(domain);
  const issues = inv.checkIssues as { code: string; message: string }[];
  const versions = await prisma.invoice.findMany({ where: { number: inv.number, id: { not: inv.id } }, include: { lines: true }, orderBy: { createdAt: "asc" } });
  const usedIn = await prisma.batchMatch.findMany({ where: { invoiceId: inv.id }, distinct: ["batchId"], select: { batch: { select: { id: true, number: true, version: true, status: true } } } });
  const name = (list: { id: string; name: string }[], i: string | null) => (i ? (list.find((x) => x.id === i)?.name ?? i) : "—");
  const canReview = user.permissions.has("invoices.review") && (inv.reviewStatus === "PENDING" || inv.reviewStatus === "CONFIRMED");
  const activeOthers = versions.filter((v) => v.reviewStatus === "PENDING" || v.reviewStatus === "CONFIRMED");
  const cc = inv.crossCheck as CrossCheckRecord | null;
  const canSuggest = !res.ok && user.permissions.has("reference.manage") && (await getSetting("ocr")).assistEnabled && (inv.reviewStatus === "PENDING" || inv.reviewStatus === "CONFIRMED");
  const pdfUrl = inv.importFileId ? `/api/files/${inv.importFileId}#page=${inv.sourcePages[0] ?? 1}` : null;

  return (
    <>
      <PageHeader
        title={`Invoice ${inv.number}`}
        subtitle={<>{inv.supplierName} · {inv.date} · <StatusBadge status={inv.reviewStatus} /> · {inv.extractionMethod}{inv.isCopy ? " · COPY" : ""}</>}
        actions={<Link className="btn btn-secondary" href="/invoices">Back to invoices</Link>}
      />
      <div className="grid gap-5 xl:grid-cols-2">
        <div>
          <Card title="Header">
            <dl className="grid grid-cols-[10rem_1fr] gap-y-1 text-sm">
              <dt className="text-slate-500">Document</dt><dd>{inv.documentTitle}</dd>
              <dt className="text-slate-500">Date / due</dt><dd>{inv.date} / {inv.dueDate ?? "—"}</dd>
              <dt className="text-slate-500">Reference</dt><dd>{inv.reference}</dd>
              <dt className="text-slate-500">Supplier</dt><dd>{inv.supplierName} (VAT {inv.supplierVatNumber ?? "—"})</dd>
              <dt className="text-slate-500">Customer</dt><dd>{inv.customerName}{inv.customerVatNumber ? ` (VAT ${inv.customerVatNumber})` : ""}</dd>
              <dt className="text-slate-500">Source</dt><dd>{inv.importFile ? <>{inv.importFile.originalName}, page {inv.sourcePages.join(", ")}</> : "Manual entry"}</dd>
              <dt className="text-slate-500">Matched to</dt>
              <dd>
                {name(ref.suppliers, res.supplierId)} / {name(ref.sites, res.siteId)} / {name(ref.accounts, res.accountId)}
                {!res.ok && <div className="text-red-700">{res.errors.join("; ")}. Fix this under Reference data.</div>}
                {canSuggest && <form action={suggestInvoiceSetupAction} className="mt-1"><input type="hidden" name="invoiceId" value={inv.id} /><button className="btn btn-secondary btn-sm">Suggest the set-up with AI</button></form>}
              </dd>
            </dl>
          </Card>
          <Card title="Lines">
            <table className="data">
              <thead><tr><th>#</th><th>Description</th><th className="num">Quantity</th><th className="num">Price</th><th className="num">Disc %</th><th className="num">VAT %</th><th className="num">Excl.</th><th className="num">Incl.</th></tr></thead>
              <tbody>
                {inv.lines.map((l) => (
                  <tr key={l.id}>
                    <td>{l.lineNo}</td><td>{l.description}</td><td className="num">{fmtL(l.quantity)}</td><td className="num">{fmtNum(l.unitPrice, 4)}</td>
                    <td className="num">{fmtNum(l.discountPercent, 2)}</td><td className="num">{fmtNum(l.vatPercent, 2)}</td>
                    <td className="num">{fmtR(l.exclTotal, inv.amountDecimals)}</td><td className="num">{fmtR(l.inclTotal, inv.amountDecimals)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><td colSpan={6} className="text-right font-medium">Discount / Excl. / VAT / Total</td><td colSpan={2} className="num font-medium">{fmtR(inv.totalDiscount, inv.amountDecimals)} / {fmtR(inv.totalExclusive, inv.amountDecimals)} / {fmtR(inv.totalVat, inv.amountDecimals)} / {fmtR(inv.grandTotal, inv.amountDecimals)}</td></tr>
              </tfoot>
            </table>
          </Card>
          <Card title="Independent AI read">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <StatusBadge status={inv.crossCheckStatus} />
              {cc?.model && <span className="text-slate-600">{cc.model}</span>}
              {cc?.at && <span className="text-slate-500">{dt(new Date(cc.at))}</span>}
              {!!cc?.attempts && <span className="text-slate-500">attempt {cc.attempts}</span>}
            </div>
            {inv.crossCheckStatus === "AGREED" && <p className="text-sm text-green-800">The AI read the PDF on its own, without seeing these figures, and every field agrees.</p>}
            {inv.crossCheckStatus === "PENDING" && <p className="text-sm text-amber-800">Queued: the AI will read the PDF on its own and compare every field.{cc?.error ? ` Last attempt failed: ${cc.error}` : ""}</p>}
            {inv.crossCheckStatus === "FAILED" && <p className="text-sm text-red-800">The AI read could not be completed: {cc?.error}. Check the figures against the PDF yourself, or run it again.</p>}
            {inv.crossCheckStatus === "SKIPPED" && <p className="text-sm text-slate-600">Not cross-checked ({inv.importFileId ? "the cross-check was switched off when this invoice was stored" : "no PDF"}).</p>}
            {inv.crossCheckStatus === "DISAGREED" && (
              <>
                <p className="mb-2 text-sm text-red-800">The AI read the PDF differently. Check these fields against the PDF before confirming; a note is required to confirm.</p>
                <table className="data">
                  <thead><tr><th>Field</th><th>Stored (used in batches)</th><th>AI read</th></tr></thead>
                  <tbody>{(cc?.differences ?? []).map((d, i) => <tr key={i}><td>{d.field}</td><td className="font-medium">{d.stored}</td><td className="text-red-800">{d.ai}</td></tr>)}</tbody>
                </table>
              </>
            )}
            {inv.importFileId && user.permissions.has("invoices.review") && inv.crossCheckStatus !== "PENDING" && (inv.reviewStatus === "PENDING" || inv.reviewStatus === "CONFIRMED") && (
              <form action={rerunCrossCheckAction} className="mt-3"><input type="hidden" name="id" value={inv.id} /><button className="btn btn-secondary btn-sm">Run the AI read again</button></form>
            )}
          </Card>
          <Card title="Checks">
            {issues.length === 0 && arithmetic.length === 0 ? (
              <p className="text-sm text-green-800">All arithmetic checks pass: quantity × price = line totals, lines add up to the totals, VAT is consistent.</p>
            ) : (
              <ul className="list-disc space-y-1 pl-5 text-sm text-red-800">
                {[...issues, ...arithmetic.filter((a) => !issues.some((i) => i.code === a.code && i.message === a.message))].map((x, i) => <li key={i}>[{x.code}] {x.message}</li>)}
              </ul>
            )}
          </Card>
          {versions.length > 0 && (
            <Card title={`Other versions of invoice ${inv.number}`}>
              <table className="data">
                <thead><tr><th>Status</th><th>Date</th><th>Customer</th><th className="num">Litres</th><th className="num">Total</th><th>Added</th></tr></thead>
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.id}>
                      <td><Link className="underline" href={`/invoices/${v.id}`}><StatusBadge status={v.reviewStatus} /></Link></td>
                      <td>{v.date}</td><td>{v.customerName}</td>
                      <td className="num">{v.lines.map((l) => fmtL(l.quantity)).join(" + ")}</td>
                      <td className="num">{fmtR(v.grandTotal, v.amountDecimals)}</td>
                      <td>{dt(v.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          {usedIn.length > 0 && (
            <Card title="Used in batches">
              <div className="flex flex-wrap gap-3 text-sm">{usedIn.map(({ batch: b }) => <Link key={b.id} className="underline" href={`/batches/${b.id}`}>#{b.number} v{b.version} <StatusBadge status={b.status} /></Link>)}</div>
            </Card>
          )}
          <Card title="Review">
            {inv.reviewedBy && <p className="mb-3 text-sm text-slate-600">Last review: {inv.reviewStatus} by {inv.reviewedBy}, {dt(inv.reviewedAt)}{inv.reviewNote ? `: "${inv.reviewNote}"` : ""}</p>}
            {canReview ? (
              <form action={reviewInvoiceAction} className="space-y-3">
                <input type="hidden" name="id" value={inv.id} />
                <div>
                  <label className="label">Note (required to reject, to replace other versions, or to accept an invoice that fails a check or that the AI read did not agree with)</label>
                  <textarea name="note" className="input w-full" rows={2} />
                </div>
                <div className="flex flex-wrap gap-2">
                  {inv.reviewStatus === "PENDING" && activeOthers.length === 0 && <button name="action" value="CONFIRM" className="btn">Confirm invoice</button>}
                  {activeOthers.length > 0 && <button name="action" value="SUPERSEDE_OTHERS" className="btn">This version replaces the others</button>}
                  <button name="action" value="REJECT" className="btn btn-danger">Reject</button>
                </div>
                {activeOthers.length > 0 && <p className="text-xs text-amber-800"><Badge tone="amber">Version conflict</Badge> The supplier issued this invoice number more than once with different contents. No version is used in batches until one replaces the others.</p>}
              </form>
            ) : <p className="text-sm text-slate-500">{inv.reviewStatus === "PENDING" ? "Waiting for a reviewer." : "No further review actions."}</p>}
          </Card>
        </div>
        <div>
          {pdfUrl ? (
            <div className="card sticky top-4 h-[85vh] overflow-hidden">
              <iframe src={pdfUrl} className="h-full w-full" title="Invoice PDF" />
            </div>
          ) : <Card><p className="text-sm text-slate-500">No PDF: entered manually.</p></Card>}
        </div>
      </div>
    </>
  );
}
