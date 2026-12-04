"use server";
import { requirePermission } from "@/lib/server/auth";
import { act, str } from "@/lib/server/action";
import { prisma } from "@/lib/server/db";
import { readStoredFile } from "@/lib/server/storage";
import { ocrInvoicePage } from "@/lib/server/ocr";
import { createInvoiceFromInput } from "@/lib/server/services/invoices";
import { audit } from "@/lib/server/audit";

export async function ocrPageAction(fd: FormData) {
  const id = str(fd, "id");
  await act(
    async () => {
      const user = await requirePermission("invoices.upload");
      const f = await prisma.invoicePageFailure.findUniqueOrThrow({ where: { id }, include: { importFile: true } });
      if (f.resolved) throw new Error("This page has already been resolved");
      const pdf = await readStoredFile(f.importFile.storedPath);
      let out;
      try {
        out = await ocrInvoicePage(new Uint8Array(pdf), f.pageNumber);
      } catch (e) {
        await audit(user, "OCR_FAILED", "InvoicePageFailure", id, { error: (e as Error).message });
        throw e;
      }
      let first: string | undefined;
      for (const inv of out.result.invoices) {
        const r = await createInvoiceFromInput(
          {
            number: inv.number,
            date: inv.date,
            reference: inv.reference,
            supplierName: inv.supplierName,
            supplierVatNumber: inv.supplierVatNumber || null,
            customerName: inv.customerName,
            amountDecimals: inv.amountDecimals,
            lines: inv.lines,
            importFileId: f.importFileId,
            sourcePages: [f.pageNumber],
            method: "AI",
            aiRaw: { model: out.model, response: out.raw },
            pageFailureId: first ? undefined : f.id,
          },
          user,
        );
        first ??= r.id;
      }
      return `/invoices/${first}`;
    },
    { ok: "AI extraction saved. Check every figure against the PDF before confirming.", to: "/invoices" },
  );
}
