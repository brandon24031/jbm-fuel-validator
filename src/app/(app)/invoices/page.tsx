import Link from "next/link";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { getSetting } from "@/lib/server/settings";
import { Card, PageHeader, dt, Empty, StatusBadge, Tabs, fmtL, fmtR, Badge } from "@/components/ui";
import { InvoiceUpload } from "./InvoiceUpload";
import { ocrPageAction } from "@/app/actions/ocr";
import { suggestInvoiceTemplateAction } from "@/app/actions/assist";
import type { Prisma } from "@/generated/prisma/client";

const STATUSES = ["PENDING", "CONFIRMED", "REJECTED", "SUPERSEDED", "ALL"] as const;

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<{ status?: string; from?: string; to?: string; q?: string }> }) {
  const user = await requirePagePermission("reports.view");
  const sp = await searchParams;
  const pendingCount = await prisma.invoice.count({ where: { reviewStatus: "PENDING" } });
  const status = (STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status! : pendingCount ? "PENDING" : "CONFIRMED";
  const where: Prisma.InvoiceWhereInput = {
    ...(status !== "ALL" ? { reviewStatus: status as "PENDING" } : {}),
    ...(sp.from || sp.to ? { date: { ...(sp.from ? { gte: sp.from } : {}), ...(sp.to ? { lte: sp.to } : {}) } } : {}),
    ...(sp.q ? { OR: [{ number: { contains: sp.q, mode: "insensitive" } }, { reference: { contains: sp.q, mode: "insensitive" } }, { customerName: { contains: sp.q, mode: "insensitive" } }] } : {}),
  };
  const [invoices, failures, ocr] = await Promise.all([
    prisma.invoice.findMany({ where, include: { lines: true }, orderBy: [{ date: "desc" }, { number: "asc" }], take: 500 }),
    prisma.invoicePageFailure.findMany({ where: { resolved: false }, include: { importFile: true }, orderBy: { createdAt: "desc" } }),
    getSetting("ocr"),
  ]);
  const files = await prisma.importFile.findMany({ where: { kind: "INVOICES" }, orderBy: { uploadedAt: "desc" }, take: 30 });
  const qs = (s: string) => `/invoices?status=${s}${sp.from ? `&from=${sp.from}` : ""}${sp.to ? `&to=${sp.to}` : ""}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}`;
  return (
    <>
      <PageHeader title="Invoices" subtitle="Supplier invoices: upload, review and confirm" actions={user.permissions.has("invoices.upload") && <Link className="btn btn-secondary" href="/invoices/new">Enter an invoice manually</Link>} />
      {user.permissions.has("invoices.upload") && <Card title="Upload invoice PDFs"><InvoiceUpload /></Card>}

      {failures.length > 0 && (
        <Card title={`Unreadable pages (${failures.length})`}>
          <p className="mb-3 text-xs text-slate-600">
            These pages could not be read from the PDF text. {ocr.enabled ? "Use AI OCR to extract them; the result always needs a review." : "AI OCR is switched off in Settings."} You can also type them in.
          </p>
          <table className="data">
            <thead><tr><th>File</th><th>Page</th><th>Problem</th><th></th></tr></thead>
            <tbody>
              {failures.map((f) => (
                <tr key={f.id}>
                  <td><a className="underline" href={`/api/files/${f.importFileId}#page=${f.pageNumber}`} target="_blank">{f.importFile.originalName}</a></td>
                  <td>{f.pageNumber}</td>
                  <td className="text-xs">{f.status === "NO_TEXT" ? "No text layer (scanned)" : (f.errors as string[]).join("; ")}</td>
                  <td className="whitespace-nowrap">
                    {user.permissions.has("invoices.upload") && (
                      <div className="flex gap-2">
                        {ocr.enabled && (
                          <form action={ocrPageAction}><input type="hidden" name="id" value={f.id} /><button className="btn btn-sm">Extract with AI</button></form>
                        )}
                        {f.status === "FAILED" && ocr.assistEnabled && user.permissions.has("reference.manage") && (
                          <form action={suggestInvoiceTemplateAction}><input type="hidden" name="pageFailureId" value={f.id} /><button className="btn btn-secondary btn-sm" title="For a new supplier layout: the AI drafts a layout definition so future invoices of this layout are read from the PDF text">Draft a layout with AI</button></form>
                        )}
                        <Link className="btn btn-secondary btn-sm" href={`/invoices/new?page=${f.id}`}>Enter manually</Link>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Card>
        <Tabs active={status} tabs={STATUSES.map((s) => ({ key: s, label: s === "PENDING" ? `Pending review (${pendingCount})` : s.charAt(0) + s.slice(1).toLowerCase(), href: qs(s) }))} />
        <form className="mb-3 flex flex-wrap items-end gap-2" action="/invoices">
          <input type="hidden" name="status" value={status} />
          <div><label className="label">From</label><input className="input" type="date" name="from" defaultValue={sp.from} /></div>
          <div><label className="label">To</label><input className="input" type="date" name="to" defaultValue={sp.to} /></div>
          <div><label className="label">Search</label><input className="input" name="q" defaultValue={sp.q} placeholder="Number, reference, customer" /></div>
          <button className="btn btn-secondary">Filter</button>
        </form>
        {invoices.length === 0 ? <Empty>No invoices.</Empty> : (
          <div className="max-h-[70vh] overflow-auto">
            <table className="data">
              <thead><tr><th>Number</th><th>Date</th><th>Supplier</th><th>Reference</th><th>Customer</th><th className="num">Litres</th><th className="num">Price</th><th className="num">Total (incl.)</th><th>Method</th><th>Status</th><th>Checks</th><th>AI read</th></tr></thead>
              <tbody>
                {invoices.map((i) => {
                  const issues = (i.checkIssues as { code: string }[]).length;
                  return (
                    <tr key={i.id}>
                      <td><Link className="underline" href={`/invoices/${i.id}`}>{i.number}</Link>{i.isCopy && <> <Badge>copy</Badge></>}</td>
                      <td>{i.date}</td>
                      <td>{i.supplierName}</td>
                      <td>{i.reference}</td>
                      <td>{i.customerName}</td>
                      <td className="num">{i.lines.map((l) => fmtL(l.quantity)).join(" + ")}</td>
                      <td className="num">{i.lines.map((l) => fmtR(l.unitPrice, 2)).join(" / ")}</td>
                      <td className="num">{fmtR(i.grandTotal, i.amountDecimals)}</td>
                      <td>{i.extractionMethod}</td>
                      <td><StatusBadge status={i.reviewStatus} /></td>
                      <td>{issues ? <Badge tone="red">{issues}</Badge> : <Badge tone="green">OK</Badge>}</td>
                      <td><StatusBadge status={i.crossCheckStatus} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Recent PDF uploads">
        {files.length === 0 ? <Empty>No PDFs uploaded yet.</Empty> : (
          <table className="data">
            <thead><tr><th>File</th><th className="num">Pages</th><th className="num">Invoices added</th><th className="num">Identical to stored</th><th>Uploaded</th></tr></thead>
            <tbody>
              {files.map((f) => (
                <tr key={f.id}>
                  <td><a className="underline" href={`/api/files/${f.id}`} target="_blank">{f.originalName}</a></td>
                  <td className="num">{f.rowCount}</td><td className="num">{f.insertedCount}</td><td className="num">{f.duplicateCount}</td>
                  <td>{f.uploadedBy}, {dt(f.uploadedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
