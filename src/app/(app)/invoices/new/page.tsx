import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader } from "@/components/ui";
import { ManualInvoiceForm, type ManualInitial } from "./ManualInvoiceForm";

export default async function NewInvoicePage({ searchParams }: { searchParams: Promise<{ page?: string; from?: string }> }) {
  await requirePagePermission("invoices.upload");
  const sp = await searchParams;
  const [suppliers, accounts] = await Promise.all([prisma.supplier.findMany({ where: { active: true } }), prisma.fleetAccount.findMany()]);
  let initial: ManualInitial = {
    number: "", date: "", reference: "", supplierName: "", supplierVatNumber: "", customerName: "", amountDecimals: 2,
    lines: [{ description: "DIESEL", quantity: "", unitPrice: "", discountPercent: "0", vatPercent: "0", exclTotal: "", inclTotal: "" }], sourcePages: [],
  };
  let pdfUrl: string | null = null;
  if (sp.page) {
    const f = await prisma.invoicePageFailure.findUnique({ where: { id: sp.page } });
    if (f) {
      initial = { ...initial, importFileId: f.importFileId, pageFailureId: f.id, sourcePages: [f.pageNumber] };
      pdfUrl = `/api/files/${f.importFileId}#page=${f.pageNumber}`;
    }
  }
  if (sp.from) {
    const src = await prisma.invoice.findUnique({ where: { id: sp.from }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    if (src) {
      initial = {
        number: src.number, date: src.date, reference: src.reference, supplierName: src.supplierName, supplierVatNumber: src.supplierVatNumber ?? "",
        customerName: src.customerName, amountDecimals: src.amountDecimals, importFileId: src.importFileId ?? undefined, sourcePages: src.sourcePages,
        lines: src.lines.map((l) => ({ description: l.description, quantity: l.quantity.toString(), unitPrice: l.unitPrice.toString(), discountPercent: l.discountPercent.toString(), vatPercent: l.vatPercent.toString(), exclTotal: l.exclTotal.toString(), inclTotal: l.inclTotal.toString() })),
      };
      if (src.importFileId) pdfUrl = `/api/files/${src.importFileId}#page=${src.sourcePages[0] ?? 1}`;
    }
  }
  return (
    <>
      <PageHeader title="Enter an invoice" subtitle="Manually entered invoices always need a review before they are used in the comparison." />
      <div className={pdfUrl ? "grid gap-5 xl:grid-cols-2" : ""}>
        <Card>
          <ManualInvoiceForm
            initial={initial}
            suppliers={suppliers.map((s) => ({ name: s.name, vat: s.vatNumbers[0] ?? "", decimals: s.amountDecimals }))}
            customers={accounts.flatMap((a) => a.invoiceCustomerAliases)}
          />
        </Card>
        {pdfUrl && <div className="card h-[85vh] overflow-hidden"><iframe src={pdfUrl} className="h-full w-full" title="Invoice page" /></div>}
      </div>
    </>
  );
}
