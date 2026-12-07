"use server";
import { z } from "zod";
import { requirePermission } from "@/lib/server/auth";
import { redirect } from "next/navigation";
import { act, str, flash, errorMessage } from "@/lib/server/action";
import { reviewInvoice, createInvoiceFromInput } from "@/lib/server/services/invoices";
import { requeueCrossCheck } from "@/lib/server/crosscheck";
import { audit } from "@/lib/server/audit";

export async function rerunCrossCheckAction(fd: FormData) {
  const id = str(fd, "id");
  await act(
    async () => {
      const user = await requirePermission("invoices.review");
      await requeueCrossCheck(id);
      await audit(user, "INVOICE_CROSSCHECK_REQUESTED", "Invoice", id);
    },
    { ok: "The independent AI read has been queued; refresh in a minute", to: `/invoices/${id}` },
  );
}

export async function reviewInvoiceAction(fd: FormData) {
  const id = str(fd, "id");
  const action = z.enum(["CONFIRM", "REJECT", "SUPERSEDE_OTHERS"]).parse(str(fd, "action"));
  await act(
    async () => {
      const user = await requirePermission("invoices.review");
      await reviewInvoice(id, action, str(fd, "note"), user);
    },
    { ok: action === "REJECT" ? "Invoice rejected" : action === "SUPERSEDE_OTHERS" ? "Invoice confirmed; the other versions are superseded" : "Invoice confirmed", to: `/invoices/${id}` },
  );
}

const num = z.string().trim().regex(/^-?\d+(\.\d+)?$/, "must be a number");
const ManualSchema = z.object({
  number: z.string().trim().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reference: z.string().trim(),
  supplierName: z.string().trim().min(1),
  supplierVatNumber: z.string().trim(),
  customerName: z.string().trim().min(1),
  amountDecimals: z.coerce.number().int().min(0).max(4),
  importFileId: z.string().optional(),
  pageFailureId: z.string().optional(),
  sourcePages: z.array(z.number().int()).default([]),
  method: z.enum(["MANUAL", "AI"]).default("MANUAL"),
  aiRaw: z.unknown().optional(),
  lines: z.array(z.object({ description: z.string().trim().min(1), quantity: num, unitPrice: num, discountPercent: num.or(z.literal("")), vatPercent: num.or(z.literal("")), exclTotal: num, inclTotal: num })).min(1),
});

export async function createManualInvoiceAction(_prev: { error?: string } | undefined, fd: FormData): Promise<{ error?: string }> {
  let id: string;
  try {
    const user = await requirePermission("invoices.upload");
    const v = ManualSchema.parse(JSON.parse(str(fd, "payload") || "{}"));
    const r = await createInvoiceFromInput(
      { ...v, supplierVatNumber: v.supplierVatNumber || null, importFileId: v.importFileId || null, lines: v.lines.map((l) => ({ ...l, discountPercent: l.discountPercent || "0", vatPercent: l.vatPercent || "0" })) },
      user,
    );
    id = r.id;
  } catch (e) {
    return { error: errorMessage(e) };
  }
  await flash("ok", "Invoice saved. Review and confirm it before it is used in the comparison.");
  redirect(`/invoices/${id}`);
}
