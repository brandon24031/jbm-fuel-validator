import "server-only";
import { fixed, Decimal } from "@/lib/money";
import type { Invoice } from "@/lib/domain/types";
import { parseInvoicePdf, type PageOutcome } from "@/lib/ingest/invoice";
import { checkInvoiceArithmetic, type InvoiceCheckIssue } from "@/lib/ingest/invoice/checks";
import { prisma } from "../db";
import { loadTemplates } from "../reference";
import { getSetting } from "../settings";
import { readStoredFile, sha256Hex, storeFile } from "../storage";
import { audit, type Actor } from "../audit";
import { invoiceToDomain, toDb } from "../convert";
import { initialCrossCheckStatus, kickCrossCheck } from "../crosscheck";

export type StoredCheckIssue = InvoiceCheckIssue | { code: "VERSION_CONFLICT"; message: string; otherInvoiceIds: string[] };

export interface InvoiceImportOutcome {
  ok: boolean;
  fileName: string;
  importFileId?: string;
  duplicateOfImportId?: string;
  pages: number;
  created: { id: string; number: string; status: string; issues: StoredCheckIssue[] }[];
  identicalAlreadyStored: string[];
  failedPages: PageOutcome[];
  message?: string;
}

export function invoiceFingerprint(inv: Pick<Invoice, "date" | "customerName" | "grandTotal" | "lines">): string {
  return JSON.stringify([inv.date, inv.customerName.toUpperCase().trim(), fixed(inv.grandTotal), inv.lines.map((l) => [fixed(l.quantity), fixed(l.unitPrice), fixed(l.exclTotal)])]);
}

export async function existingVersions(number: string, supplierName: string, supplierVat: string | null) {
  const rows = await prisma.invoice.findMany({
    where: {
      number,
      reviewStatus: { in: ["PENDING", "CONFIRMED"] },
      OR: [{ supplierVatNumber: supplierVat ?? "__none__" }, { supplierName }],
    },
    include: { lines: true, importFile: { select: { originalName: true } } },
  });
  return rows.map(invoiceToDomain);
}

export async function importInvoicePdf(data: Uint8Array, fileName: string, actor: Actor): Promise<InvoiceImportOutcome> {
  const sha = sha256Hex(data);
  const dupe = await prisma.importFile.findUnique({ where: { kind_sha256: { kind: "INVOICES", sha256: sha } } });
  if (dupe) {
    return {
      ok: false,
      fileName,
      duplicateOfImportId: dupe.id,
      pages: 0,
      created: [],
      identicalAlreadyStored: [],
      failedPages: [],
      message: `This exact file was already uploaded on ${dupe.uploadedAt.toLocaleString("en-ZA")} by ${dupe.uploadedBy} as "${dupe.originalName}"`,
    };
  }
  if (!(data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46)) {
    return { ok: false, fileName, pages: 0, created: [], identicalAlreadyStored: [], failedPages: [], message: "The file is not a PDF" };
  }

  const templates = await loadTemplates();
  const parsed = await parseInvoicePdf(data, fileName, templates);
  const { autoConfirmTextInvoices } = await getSetting("validation");
  // With the cross-check on, nothing is confirmed here: the worker confirms once the independent AI read agrees.
  const crossCheckStatus = await initialCrossCheckStatus(true);
  const storedPath = await storeFile(data, sha, ".pdf");

  const outcome: InvoiceImportOutcome = { ok: true, fileName, pages: parsed.pages.length, created: [], identicalAlreadyStored: [], failedPages: parsed.pages.filter((p) => p.status !== "PARSED") };

  const file = await prisma.importFile.create({
    data: {
      kind: "INVOICES",
      originalName: fileName,
      sha256: sha,
      sizeBytes: data.byteLength,
      storedPath,
      rowCount: parsed.pages.length,
      issues: outcome.failedPages as object[],
      uploadedById: actor.id,
      uploadedBy: actor.username,
    },
  });
  outcome.importFileId = file.id;

  for (const inv of parsed.invoices) {
    const r = await storeParsedInvoice(inv, parsed.checks[inv.id] ?? [], file.id, { autoConfirmTextInvoices, crossCheckStatus });
    if (r === "IDENTICAL") outcome.identicalAlreadyStored.push(inv.number);
    else outcome.created.push(r);
  }

  for (const p of outcome.failedPages) {
    await prisma.invoicePageFailure.create({
      data: { importFileId: file.id, pageNumber: p.pageNumber, status: p.status, errors: "errors" in p ? p.errors : [] },
    });
  }
  await prisma.importFile.update({ where: { id: file.id }, data: { insertedCount: outcome.created.length, duplicateCount: outcome.identicalAlreadyStored.length } });
  await audit(actor, "IMPORT_INVOICES", "ImportFile", file.id, {
    fileName,
    sha,
    pages: outcome.pages,
    created: outcome.created.map((c) => `${c.number}:${c.status}`),
    identicalAlreadyStored: outcome.identicalAlreadyStored,
    failedPages: outcome.failedPages.map((p) => p.pageNumber),
  });
  if (crossCheckStatus === "PENDING" && outcome.created.length) kickCrossCheck();
  return outcome;
}

/** Store one invoice read from PDF text (shared by upload and re-reading after a new layout is added). */
async function storeParsedInvoice(
  inv: Invoice,
  checks: InvoiceCheckIssue[],
  importFileId: string,
  opts: { autoConfirmTextInvoices: boolean; crossCheckStatus: "PENDING" | "SKIPPED" },
): Promise<"IDENTICAL" | InvoiceImportOutcome["created"][number]> {
  const issues: StoredCheckIssue[] = [...checks];
  const versions = await existingVersions(inv.number, inv.supplierName, inv.supplierVatNumber);
  const fp = invoiceFingerprint(inv);
  if (versions.some((v) => invoiceFingerprint(v) === fp)) return "IDENTICAL";
  if (versions.length) {
    issues.push({
      code: "VERSION_CONFLICT",
      message: `Invoice ${inv.number} already exists with different contents (${versions.map((v) => `${v.lines.map((l) => l.quantity.toFixed(2) + " L").join(" + ")}, R${v.grandTotal.toFixed(v.amountDecimals)}`).join("; ")}). Decide which version is correct.`,
      otherInvoiceIds: versions.map((v) => v.id),
    });
  }
  // With the cross-check on, nothing is confirmed here: the worker confirms once the independent AI read agrees.
  const autoConfirm = opts.autoConfirmTextInvoices && issues.length === 0 && opts.crossCheckStatus === "SKIPPED";
  const created = await prisma.invoice.create({
    data: {
      importFileId,
      number: inv.number,
      documentTitle: inv.documentTitle,
      isCopy: inv.isCopy,
      date: inv.date,
      dueDate: inv.dueDate,
      reference: inv.reference,
      supplierName: inv.supplierName,
      supplierVatNumber: inv.supplierVatNumber,
      customerName: inv.customerName,
      customerVatNumber: inv.customerVatNumber,
      totalDiscount: toDb(inv.totalDiscount),
      totalExclusive: toDb(inv.totalExclusive),
      totalVat: toDb(inv.totalVat),
      grandTotal: toDb(inv.grandTotal),
      amountDecimals: inv.amountDecimals,
      sourcePages: inv.sourcePages,
      extractionMethod: "TEXT",
      reviewStatus: autoConfirm ? "CONFIRMED" : "PENDING",
      checkIssues: issues as object[],
      crossCheckStatus: opts.crossCheckStatus,
      reviewedBy: autoConfirm ? "system (text extraction passed all checks)" : null,
      reviewedAt: autoConfirm ? new Date() : null,
      lines: {
        create: inv.lines.map((l) => ({
          lineNo: l.lineNo,
          description: l.description,
          quantity: toDb(l.quantity),
          unitPrice: toDb(l.unitPrice),
          discountPercent: toDb(l.discountPercent),
          vatPercent: toDb(l.vatPercent),
          exclTotal: toDb(l.exclTotal),
          inclTotal: toDb(l.inclTotal),
        })),
      },
    },
  });
  return { id: created.id, number: created.number, status: created.reviewStatus, issues };
}

/**
 * Re-read a stored PDF with the current layouts and store the invoices on pages
 * that could not be read before (e.g. after a new layout was added).
 */
export async function rereadUnreadPages(importFileId: string, actor: Actor): Promise<{ created: string[]; stillUnread: number[] }> {
  const file = await prisma.importFile.findUniqueOrThrow({ where: { id: importFileId } });
  const open = await prisma.invoicePageFailure.findMany({ where: { importFileId, resolved: false } });
  const openPages = new Set(open.map((f) => f.pageNumber));
  const parsed = await parseInvoicePdf(new Uint8Array(await readStoredFile(file.storedPath)), file.originalName, await loadTemplates());
  const { autoConfirmTextInvoices } = await getSetting("validation");
  const crossCheckStatus = await initialCrossCheckStatus(true);
  const created: string[] = [];
  for (const inv of parsed.invoices) {
    if (!inv.sourcePages.every((p) => openPages.has(p))) continue; // already stored from an earlier read
    const r = await storeParsedInvoice(inv, parsed.checks[inv.id] ?? [], importFileId, { autoConfirmTextInvoices, crossCheckStatus });
    const invoiceId = r === "IDENTICAL" ? null : r.id;
    if (invoiceId) created.push(inv.number);
    await prisma.invoicePageFailure.updateMany({ where: { importFileId, resolved: false, pageNumber: { in: inv.sourcePages } }, data: { resolved: true, invoiceId } });
    for (const p of inv.sourcePages) openPages.delete(p);
  }
  await audit(actor, "INVOICE_PAGES_REREAD", "ImportFile", importFileId, { created, stillUnread: [...openPages] });
  if (created.length && crossCheckStatus === "PENDING") kickCrossCheck();
  return { created, stillUnread: [...openPages].sort((a, b) => a - b) };
}

/* ---------------- review actions ---------------- */

export async function reviewInvoice(id: string, action: "CONFIRM" | "REJECT" | "SUPERSEDE_OTHERS", note: string, actor: Actor) {
  const inv = await prisma.invoice.findUniqueOrThrow({ where: { id }, include: { lines: true, importFile: { select: { originalName: true } } } });
  if (action === "REJECT") {
    if (!note.trim()) throw new Error("A reason is required to reject an invoice");
    await prisma.invoice.update({ where: { id }, data: { reviewStatus: "REJECTED", reviewNote: note, reviewedById: actor.id, reviewedBy: actor.username, reviewedAt: new Date() } });
    await audit(actor, "INVOICE_REJECTED", "Invoice", id, { number: inv.number, note });
    return;
  }
  const domain = invoiceToDomain(inv);
  const arithmetic = checkInvoiceArithmetic(domain);
  if (arithmetic.length && !note.trim()) throw new Error("This invoice fails its arithmetic checks; a note explaining why it is accepted is required");
  if (inv.crossCheckStatus !== "AGREED" && inv.crossCheckStatus !== "SKIPPED" && !note.trim()) {
    const why = inv.crossCheckStatus === "DISAGREED" ? "disagrees with these figures" : inv.crossCheckStatus === "FAILED" ? "could not be completed" : "has not finished yet";
    throw new Error(`The independent AI read of this invoice ${why}; a note explaining why it is accepted is required`);
  }
  const issues = (inv.checkIssues as StoredCheckIssue[]) ?? [];
  const conflict = issues.find((i): i is Extract<StoredCheckIssue, { code: "VERSION_CONFLICT" }> => i.code === "VERSION_CONFLICT");
  const others = await existingVersions(inv.number, inv.supplierName, inv.supplierVatNumber);
  const otherIds = others.filter((o) => o.id !== id).map((o) => o.id);

  if (action === "CONFIRM" && (conflict || otherIds.length)) {
    throw new Error("Other versions of this invoice exist. Use “This version replaces the others” or reject one of them.");
  }
  await prisma.$transaction(async (tx) => {
    if (action === "SUPERSEDE_OTHERS" && otherIds.length) {
      await tx.invoice.updateMany({
        where: { id: { in: otherIds } },
        data: { reviewStatus: "SUPERSEDED", reviewNote: `Superseded by ${inv.number} (${inv.id}): ${note}`, reviewedById: actor.id, reviewedBy: actor.username, reviewedAt: new Date() },
      });
    }
    await tx.invoice.update({ where: { id }, data: { reviewStatus: "CONFIRMED", reviewNote: note || null, reviewedById: actor.id, reviewedBy: actor.username, reviewedAt: new Date() } });
  });
  await audit(actor, action === "SUPERSEDE_OTHERS" ? "INVOICE_SUPERSEDES" : "INVOICE_CONFIRMED", "Invoice", id, { number: inv.number, superseded: otherIds, note });
}

/* ---------------- manual entry (also used to correct OCR output) ---------------- */

export interface ManualInvoiceInput {
  number: string;
  date: string;
  reference: string;
  supplierName: string;
  supplierVatNumber: string | null;
  customerName: string;
  amountDecimals: number;
  lines: { description: string; quantity: string; unitPrice: string; discountPercent: string; vatPercent: string; exclTotal: string; inclTotal: string }[];
  importFileId: string | null;
  sourcePages: number[];
  method: "MANUAL" | "AI";
  aiRaw?: unknown;
  pageFailureId?: string;
}

export async function createInvoiceFromInput(input: ManualInvoiceInput, actor: Actor) {
  const D = (s: string) => new Decimal(s);
  const lines = input.lines.map((l, i) => ({
    lineNo: i + 1,
    description: l.description,
    quantity: D(l.quantity),
    unitPrice: D(l.unitPrice),
    discountPercent: D(l.discountPercent || "0"),
    vatPercent: D(l.vatPercent || "0"),
    exclTotal: D(l.exclTotal),
    inclTotal: D(l.inclTotal),
  }));
  const totalExclusive = lines.reduce((a, l) => a.plus(l.exclTotal), D("0"));
  const grandTotal = lines.reduce((a, l) => a.plus(l.inclTotal), D("0"));
  const domain: Invoice = {
    id: "new",
    number: input.number,
    documentTitle: "TAX INVOICE",
    isCopy: false,
    date: input.date,
    dueDate: null,
    reference: input.reference,
    supplierName: input.supplierName,
    supplierVatNumber: input.supplierVatNumber,
    customerName: input.customerName,
    customerVatNumber: null,
    totalDiscount: D("0"),
    totalExclusive,
    totalVat: grandTotal.minus(totalExclusive),
    grandTotal,
    amountDecimals: input.amountDecimals,
    lines: lines.map((l) => ({ ...l, id: String(l.lineNo) })),
    sourceFile: "",
    sourcePages: input.sourcePages,
    extractionMethod: input.method,
  };
  const issues: StoredCheckIssue[] = checkInvoiceArithmetic(domain);
  const versions = await existingVersions(input.number, input.supplierName, input.supplierVatNumber);
  if (versions.length) {
    issues.push({ code: "VERSION_CONFLICT", message: `Invoice ${input.number} already exists`, otherInvoiceIds: versions.map((v) => v.id) });
  }
  const crossCheckStatus = await initialCrossCheckStatus(!!input.importFileId && input.sourcePages.length > 0);
  const created = await prisma.invoice.create({
    data: {
      crossCheckStatus,
      importFileId: input.importFileId,
      number: input.number,
      documentTitle: "TAX INVOICE",
      date: input.date,
      reference: input.reference,
      supplierName: input.supplierName,
      supplierVatNumber: input.supplierVatNumber,
      customerName: input.customerName,
      totalDiscount: "0",
      totalExclusive: toDb(totalExclusive),
      totalVat: toDb(domain.totalVat),
      grandTotal: toDb(grandTotal),
      amountDecimals: input.amountDecimals,
      sourcePages: input.sourcePages,
      extractionMethod: input.method,
      reviewStatus: "PENDING", // manual and AI invoices always need a review
      checkIssues: issues as object[],
      aiRaw: input.aiRaw === undefined ? undefined : (input.aiRaw as object),
      lines: { create: lines.map((l) => ({ ...l, quantity: toDb(l.quantity), unitPrice: toDb(l.unitPrice), discountPercent: toDb(l.discountPercent), vatPercent: toDb(l.vatPercent), exclTotal: toDb(l.exclTotal), inclTotal: toDb(l.inclTotal) })) },
    },
  });
  if (input.pageFailureId) {
    await prisma.invoicePageFailure.update({ where: { id: input.pageFailureId }, data: { resolved: true, invoiceId: created.id } });
  }
  await audit(actor, input.method === "AI" ? "INVOICE_AI_EXTRACTED" : "INVOICE_MANUAL_ENTRY", "Invoice", created.id, { number: input.number, issues: issues.length });
  if (crossCheckStatus === "PENDING") kickCrossCheck();
  return { id: created.id, issues };
}
