import "server-only";
import { z } from "zod";
import type { FuelTransaction, Invoice, ReferenceData } from "@/lib/domain/types";
import { categorize, UNCATEGORISED } from "@/lib/reconcile/categorize";
import { norm, resolveInvoice, resolveTransaction } from "@/lib/reconcile/resolve";
import { parseInvoicePages } from "@/lib/ingest/invoice";
import { extractPdfText, type PageText } from "@/lib/ingest/invoice/pdfText";
import { STANDARD_TAX_INVOICE, type InvoiceTemplate } from "@/lib/ingest/invoice/template";
import type { AiInvoice } from "@/lib/ingest/invoice/crosscheck";
import { RPS_PROFILE, type ExportProfile } from "@/lib/ingest/csv/profiles";
import {
  CategoryRuleProposal,
  DepotMappingProposal,
  InvoiceSetupProposal,
  TemplateProposal,
  verifyCategoryRule,
  verifyDepotMapping,
  verifyInvoiceSetup,
  verifyProfile,
  verifyTemplate,
  type CheckResult,
} from "@/lib/assist/verify";
import { prisma } from "./db";
import { loadProfiles, loadReferenceData, loadTemplates } from "./reference";
import { invoiceToDomain, txnToDomain } from "./convert";
import { readStoredFile } from "./storage";
import { assistModel, callOpenRouterJson } from "./ai";
import { aiReadInvoicePages } from "./ocr";
import { audit, type Actor } from "./audit";
import { rereadUnreadPages } from "./services/invoices";

/**
 * AI-drafted set-up for things the system has not seen before.
 * The AI drafts; the system checks the draft deterministically (src/lib/assist/verify.ts);
 * a person applies it. Nothing here changes reference data except applySuggestion().
 */

export type SuggestionKind = "CATEGORY_RULE" | "DEPOT_MAPPING" | "INVOICE_SETUP" | "INVOICE_TEMPLATE" | "EXPORT_PROFILE";

const RULES =
  "You help maintain the reference data of a fuel-invoice reconciliation system whose figures must be 100% reliable. " +
  "Use only ids that appear in the data given. Never invent values that are not printed in the source. " +
  "If you are not sure, say so in the reasoning: a person reviews every suggestion and the system tests it before it can be applied.";

const json = (v: unknown) => JSON.stringify(v, null, 1);

/** An UPPER_CASE code not in `taken` (suffix _2, _3, ... when needed). */
export function uniqueCode(code: string, taken: string[]): string {
  const base = code.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "NEW";
  const used = new Set(taken.map((t) => t.toUpperCase()));
  let c = base;
  for (let n = 2; used.has(c); n++) c = `${base}_${n}`;
  return c;
}

async function allTransactions(): Promise<FuelTransaction[]> {
  const rows = await prisma.fuelTransaction.findMany({ include: { importFile: { select: { originalName: true } } } });
  return rows.map(txnToDomain);
}

async function activeInvoices(): Promise<Invoice[]> {
  const rows = await prisma.invoice.findMany({ where: { reviewStatus: { in: ["PENDING", "CONFIRMED"] } }, include: { lines: true, importFile: { select: { originalName: true } } } });
  return rows.map(invoiceToDomain);
}

async function store(kind: SuggestionKind, subject: string, title: string, proposal: unknown, reasoning: string, check: CheckResult, model: string, actor: Actor) {
  const s = await prisma.aiSuggestion.create({
    data: { kind, subject, title, proposal: proposal as object, reasoning, check: check as object, model, createdBy: actor.username },
  });
  await audit(actor, "AI_SUGGESTION_CREATED", "AiSuggestion", s.id, { kind, subject, title, proposal, ok: check.ok });
  return s.id;
}

async function ask<T>(schemaName: string, schema: object, parse: z.ZodType<T>, prompt: string): Promise<{ value: T; model: string }> {
  const model = await assistModel();
  const { json: out } = await callOpenRouterJson({ model, schemaName, schema, content: [{ type: "text", text: `${RULES}\n\n${prompt}` }] });
  const r = parse.safeParse(out);
  if (!r.success) throw new Error(`The AI answer was not in the expected shape: ${r.error.issues[0]?.message ?? "invalid"}`);
  return { value: r.data, model };
}

const S = { type: "string" } as const;
const NS = { type: ["string", "null"] } as const;
const obj = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const arr = (items: unknown) => ({ type: "array", items });

/* ================= 1. uncategorised vehicles → category rule ================= */

const groupKey = (fleetGroup: string | null, vehicle: string) => `${norm(fleetGroup ?? "")}|${norm(vehicle)}`;

export async function listUncategorised(): Promise<{ key: string; fleetGroup: string | null; vehicle: string; count: number; litres: string }[]> {
  const [ref, all] = await Promise.all([loadReferenceData(), allTransactions()]);
  const groups = new Map<string, FuelTransaction[]>();
  for (const t of all) if (categorize(t, ref).categoryId === UNCATEGORISED) groups.set(groupKey(t.fleetGroup, t.vehicle), [...(groups.get(groupKey(t.fleetGroup, t.vehicle)) ?? []), t]);
  return [...groups.entries()]
    .map(([key, ts]) => ({ key, fleetGroup: ts[0]!.fleetGroup, vehicle: ts[0]!.vehicle, count: ts.length, litres: ts.reduce((a, t) => a.plus(t.litres), ts[0]!.litres.times(0)).toFixed(2) }))
    .sort((a, b) => b.count - a.count);
}

function uncategorisedSubject(key: string, ref: ReferenceData, all: FuelTransaction[]) {
  return all.filter((t) => groupKey(t.fleetGroup, t.vehicle) === key && categorize(t, ref).categoryId === UNCATEGORISED);
}

export async function suggestCategoryRule(key: string, actor: Actor): Promise<string> {
  const [ref, all] = await Promise.all([loadReferenceData(), allTransactions()]);
  const subject = uncategorisedSubject(key, ref, all);
  if (!subject.length) throw new Error("There are no uncategorised transactions for this vehicle any more");
  const t = subject[0]!;
  const examples = ref.categories.map((c) => ({
    category: c.id,
    vehicles: [...new Set(all.filter((x) => categorize(x, ref).categoryId === c.id).map((x) => `${x.vehicle} [fleet group ${x.fleetGroup ?? "none"}]`))].slice(0, 25),
  }));
  const { value, model } = await ask(
    "category_rule",
    obj({ field: { type: "string", enum: ["fleetGroup", "vehicle", "registration", "depot"] }, operator: { type: "string", enum: ["equals", "startsWith", "contains"] }, value: S, categoryId: S, reasoning: S }),
    CategoryRuleProposal.extend({ reasoning: z.string() }),
    `Fuel transactions are split into categories by ordered rules (first match wins). These transactions match no rule:\n` +
      json({ fleetGroup: t.fleetGroup, vehicle: t.vehicle, registrations: [...new Set(subject.map((x) => x.registration))].slice(0, 10), depots: [...new Set(subject.map((x) => x.depot))], transactions: subject.length }) +
      `\n\nCategories: ${json(ref.categories)}\nExisting rules (in order): ${json(ref.categoryRules)}\nVehicles already in each category: ${json(examples)}\n\n` +
      `Propose ONE new rule (it will be added last) that puts these transactions in the right category. Prefer a narrow rule (e.g. vehicle equals ...) unless a naming pattern clearly applies.`,
  );
  const { reasoning, ...proposal } = value;
  const check = verifyCategoryRule(proposal, ref, all, subject);
  return store("CATEGORY_RULE", key, `Fuel category for "${t.vehicle}" (fleet group ${t.fleetGroup ?? "none"})`, proposal, reasoning, check, model, actor);
}

/* ================= 2. unmapped depot → depot mapping ================= */

const depotKey = (profileCode: string, depot: string, fleetGroup: string | null) => `${profileCode}|${depot}|${fleetGroup ?? ""}`;
function parseDepotKey(key: string) {
  const [profileCode, depot, fleetGroup] = key.split("|") as [string, string, string];
  return { profileCode, depot, fleetGroup: fleetGroup || null };
}
function unmappedSubject(key: string, ref: ReferenceData, all: FuelTransaction[]) {
  const k = parseDepotKey(key);
  return all.filter((t) => t.profileCode === k.profileCode && norm(t.depot) === norm(k.depot) && (t.fleetGroup ?? null) === k.fleetGroup && resolveTransaction(t, ref).kind === "UNMAPPED");
}

export async function suggestDepotMapping(profileCode: string, depot: string, fleetGroup: string | null, actor: Actor): Promise<string> {
  const key = depotKey(profileCode, depot, fleetGroup);
  const [ref, all] = await Promise.all([loadReferenceData(), allTransactions()]);
  const subject = unmappedSubject(key, ref, all);
  if (!subject.length) throw new Error("There are no unmapped transactions for this depot any more");
  const siteName = (id: string | null) => ref.sites.find((s) => s.id === id)?.name ?? id;
  const { value, model } = await ask(
    "depot_mapping",
    obj({ siteId: S, accountId: NS, fleetGroup: NS, reasoning: S }),
    DepotMappingProposal.extend({ reasoning: z.string() }),
    `A fuel export (format ${profileCode}) names a depot that is not mapped to a supplier site:\n` +
      json({ depot, fleetGroup, transactions: subject.length, dates: [...new Set(subject.map((t) => t.businessDate))].sort().slice(0, 10) }) +
      `\n\nSites: ${json(ref.sites.map((s) => ({ id: s.id, name: s.name, supplier: ref.suppliers.find((x) => x.id === s.supplierId)?.name, invoiceReferenceTokens: s.invoiceReferenceTokens })))}` +
      `\nExisting depot mappings: ${json(ref.mappingRules.map((m) => ({ export: m.profileCode, depot: m.depotValue, fleetGroup: m.fleetGroup, site: siteName(m.siteId), accountId: m.accountId, exclude: m.exclude })))}` +
      `\nFleet accounts: ${json(ref.accounts.map((a) => ({ id: a.id, code: a.code, name: a.name })))}\n\n` +
      `Propose the site this depot is. Use accountId null (bill to the transaction's own fleet group) and fleetGroup null (any) unless the existing mappings show otherwise. ` +
      `You may not exclude fuel: if no site fits, return the closest siteId and explain in the reasoning that no site fits.`,
  );
  const { reasoning, ...proposal } = value;
  const check = verifyDepotMapping(proposal, { profileCode, depot }, ref, all, subject);
  return store("DEPOT_MAPPING", key, `Site for ${profileCode} depot "${depot}"${fleetGroup ? ` (${fleetGroup})` : ""}`, proposal, reasoning, check, model, actor);
}

/* ================= 3. unrecognised invoice → supplier / site / customer set-up ================= */

export async function suggestInvoiceSetup(invoiceId: string, actor: Actor): Promise<string> {
  const [ref, invoices] = await Promise.all([loadReferenceData(), activeInvoices()]);
  const row = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: true, importFile: { select: { originalName: true } } } });
  const inv = invoiceToDomain(row);
  const res = resolveInvoice(inv, ref);
  if (res.ok) throw new Error("This invoice is already recognised");
  const { value, model } = await ask(
    "invoice_setup",
    obj({
      supplier: obj({ action: { type: "string", enum: ["existing", "new"] }, supplierId: NS, newName: NS, addNameAlias: NS, addVatNumber: NS }),
      site: obj({ action: { type: "string", enum: ["existing", "new", "none"] }, siteId: NS, newName: NS, addReferenceToken: NS, addDescriptionToken: NS }),
      account: obj({ accountId: NS, addCustomerAlias: NS }),
      reasoning: S,
    }),
    InvoiceSetupProposal.extend({ reasoning: z.string() }),
    `An invoice cannot be matched to the reference data:\n` +
      json({ number: inv.number, supplierName: inv.supplierName, supplierVatNumber: inv.supplierVatNumber, reference: inv.reference, customerName: inv.customerName, lineDescriptions: inv.lines.map((l) => l.description), problems: res.errors }) +
      `\n\nHow matching works: supplier = VAT number (or a printed-name alias); site = the invoice reference text before the date must equal one of the site's reference tokens (else a description token found in every line); account = customer name must equal one of the account's customer aliases (exact, ignoring case and spacing).` +
      `\nSuppliers: ${json(ref.suppliers)}\nSites: ${json(ref.sites)}\nFleet accounts: ${json(ref.accounts)}\n\n` +
      `Propose the smallest change that makes this invoice match: prefer adding an alias/token to an existing record. Create a new supplier only for a VAT number not configured; create a new site only if no existing site of that supplier is meant. ` +
      `Never create accounts. Aliases and tokens must be copied exactly from the invoice text (e.g. the reference label before the date). Use null for anything you do not change. For a supplier that is already right use action "existing" with its id and nulls.`,
  );
  const { reasoning, ...proposal } = value;
  const check = verifyInvoiceSetup(proposal, ref, inv, invoices.filter((o) => o.id !== inv.id));
  return store("INVOICE_SETUP", invoiceId, `Set-up for invoice ${inv.number} (${inv.supplierName})`, proposal, reasoning, check, model, actor);
}

/* ================= 4. unread PDF page → invoice layout ================= */

function pageAsLines(page: PageText): string {
  const rows = new Map<number, typeof page.items>();
  for (const i of page.items) {
    const y = Math.round(i.y / 2.5) * 2.5;
    rows.set(y, [...(rows.get(y) ?? []), i]);
  }
  return [...rows.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([y, items]) => `y=${y.toFixed(0)}: ${items.sort((a, b) => a.x - b.x).map((i) => `[x=${i.x.toFixed(0)}..${(i.x + i.w).toFixed(0)}] ${i.str}`).join("  |  ")}`)
    .join("\n");
}

const templateSchema = obj({
  code: S,
  name: S,
  titles: arr(S),
  copyTitles: arr(S),
  header: obj({ number: S, reference: S, date: S, dueDate: S, page: S, stopLabels: arr(S) }),
  parties: obj({ from: S, to: S, supplierVat: S, customerVat: S }),
  columns: obj({ description: S, quantity: S, unitPrice: S, discount: S, vat: S, exclTotal: S, inclTotal: S }),
  totals: obj({ discount: S, exclusive: S, vat: S, subTotal: S, grandTotal: S }),
  columnTolerance: { type: "number" },
  wrapDistance: { type: "number" },
  reasoning: S,
});

interface TemplateSuggestion {
  template: InvoiceTemplate;
  importFileId: string;
  pageNumber: number;
  aiRead: AiInvoice[] | null;
}

async function checkTemplate(p: TemplateSuggestion, pages: PageText[]): Promise<CheckResult> {
  return verifyTemplate(p.template, pages, await loadTemplates(), p.pageNumber, p.aiRead);
}

export async function suggestInvoiceTemplate(pageFailureId: string, actor: Actor): Promise<string> {
  const f = await prisma.invoicePageFailure.findUniqueOrThrow({ where: { id: pageFailureId }, include: { importFile: true } });
  if (f.resolved) throw new Error("This page has already been resolved");
  if (f.status === "NO_TEXT") throw new Error("This page is a scanned image, so no layout can read it: use “Extract with AI” instead");
  const pdf = new Uint8Array(await readStoredFile(f.importFile.storedPath));
  const pages = await extractPdfText(pdf);
  const page = pages[f.pageNumber - 1];
  if (!page) throw new Error("The page is not in the stored PDF");
  const existing = await loadTemplates();
  const { value, model } = await ask(
    "invoice_template",
    templateSchema,
    TemplateProposal.extend({ reasoning: z.string() }),
    `A supplier invoice PDF page could not be read by the existing layouts. Errors: ${json(f.errors)}\n\n` +
      `The layout reader finds text items whose text EQUALS the labels you give (exactly as printed, including punctuation such as a trailing colon), then reads values next to/below them: ` +
      `the document title, header fields (number, reference, date, due date, page "n/m", plus stopLabels = other labels in the header block that are not values), the FROM and TO party labels with the supplier/customer VAT labels, ` +
      `the line-table column headers, and the totals block labels. columnTolerance = max points between a value's right edge and its column header's right edge; wrapDistance = max points a wrapped description line sits below its row.\n` +
      `An existing layout, for reference: ${json(STANDARD_TAX_INVOICE)}\nExisting layout codes: ${existing.map((t) => t.code).join(", ")}\n\n` +
      `The page text, row by row (y grows upwards; x positions in points):\n${pageAsLines(page)}\n\n` +
      `Return a layout for this page, with a short UPPER_CASE code naming the supplier and document. Every label must appear exactly in the page text. If a label truly does not exist on this layout, reuse the closest printed label and say so in the reasoning.`,
  );
  const { reasoning, ...drafted } = value;
  const template = { ...drafted, code: uniqueCode(drafted.code, (await prisma.invoiceTemplate.findMany({ select: { code: true } })).map((t) => t.code)) };
  // Find the invoice the draft reads, then let the AI read those pages on its own (without the layout's figures).
  const draftRead = parseInvoicePages(pages, f.importFile.originalName, [...existing, template]).invoices.find((i) => i.sourcePages.includes(f.pageNumber));
  let aiRead: AiInvoice[] | null = null;
  if (draftRead) {
    try {
      aiRead = (await aiReadInvoicePages(pdf, draftRead.sourcePages, "verify")).result.invoices;
    } catch {
      aiRead = null;
    }
  }
  const proposal: TemplateSuggestion = { template, importFileId: f.importFileId, pageNumber: f.pageNumber, aiRead };
  const check = await checkTemplate(proposal, pages);
  return store("INVOICE_TEMPLATE", pageFailureId, `Invoice layout for ${f.importFile.originalName}, page ${f.pageNumber}`, proposal, reasoning, check, model, actor);
}

/* ================= 5. unknown CSV export → export profile ================= */

const profileSchema = obj({
  code: S,
  name: S,
  headerSignature: arr(S),
  columns: obj({ externalId: S, depot: S, registration: S, vehicle: S, unitPrice: S, amount: S, litres: NS, creditLitres: NS, debitLitres: NS, type: NS }),
  timestamp: obj({ kind: { type: "string", enum: ["datetime", "dateAndTime"] }, column: NS, dateColumn: NS, timeColumn: NS }),
  altTimestamp: { anyOf: [obj({ kind: { type: "string", enum: ["datetime", "dateAndTime"] }, column: NS, dateColumn: NS, timeColumn: NS }), { type: "null" }] },
  timestampOffsetHours: { type: "integer" },
  businessDayCutoffHour: { type: "integer" },
  includeTypes: { anyOf: [arr(S), { type: "null" }] },
  fleetGroup: obj({ column: NS, valueMap: arr(obj({ source: S, code: S })), filenameTokens: arr(obj({ token: S, code: S })) }),
  reasoning: S,
});

const TsAnswer = z.object({ kind: z.enum(["datetime", "dateAndTime"]), column: z.string().nullable(), dateColumn: z.string().nullable(), timeColumn: z.string().nullable() });
const ProfileAnswer = z.object({
  code: z.string().regex(/^[A-Z0-9_]+$/),
  name: z.string().min(1),
  headerSignature: z.array(z.string().min(1)).min(3),
  columns: z.object({ externalId: z.string(), depot: z.string(), registration: z.string(), vehicle: z.string(), unitPrice: z.string(), amount: z.string(), litres: z.string().nullable(), creditLitres: z.string().nullable(), debitLitres: z.string().nullable(), type: z.string().nullable() }),
  timestamp: TsAnswer,
  altTimestamp: TsAnswer.nullable(),
  timestampOffsetHours: z.number().int().min(-14).max(14),
  businessDayCutoffHour: z.number().int().min(0).max(23),
  includeTypes: z.array(z.string()).nullable(),
  fleetGroup: z.object({ column: z.string().nullable(), valueMap: z.array(z.object({ source: z.string(), code: z.string() })), filenameTokens: z.array(z.object({ token: z.string(), code: z.string() })) }),
  reasoning: z.string(),
});

function toTs(t: z.infer<typeof TsAnswer>) {
  return t.kind === "datetime" ? { kind: "datetime" as const, column: t.column ?? "" } : { kind: "dateAndTime" as const, dateColumn: t.dateColumn ?? "", timeColumn: t.timeColumn ?? "" };
}
function toProfile(a: z.infer<typeof ProfileAnswer>): ExportProfile {
  const opt = (s: string | null) => s ?? undefined;
  return {
    code: a.code,
    name: a.name,
    headerSignature: a.headerSignature,
    columns: { externalId: a.columns.externalId, depot: a.columns.depot, registration: a.columns.registration, vehicle: a.columns.vehicle, unitPrice: a.columns.unitPrice, amount: a.columns.amount, litres: opt(a.columns.litres), creditLitres: opt(a.columns.creditLitres), debitLitres: opt(a.columns.debitLitres), type: opt(a.columns.type) },
    timestamp: toTs(a.timestamp),
    ...(a.altTimestamp ? { altTimestamp: toTs(a.altTimestamp) } : {}),
    timestampOffsetHours: a.timestampOffsetHours,
    businessDayCutoffHour: a.businessDayCutoffHour,
    ...(a.includeTypes ? { includeTypes: a.includeTypes } : {}),
    fleetGroup: {
      ...(a.fleetGroup.column ? { column: a.fleetGroup.column } : {}),
      valueMap: Object.fromEntries(a.fleetGroup.valueMap.map((v) => [v.source.trim().toUpperCase(), v.code])),
      filenameTokens: Object.fromEntries(a.fleetGroup.filenameTokens.map((v) => [v.token.trim().toUpperCase(), v.code])),
    },
  };
}

export function sampleOf(csv: string, maxLines = 40): string {
  return csv.replace(/^﻿/, "").split(/\r?\n/).slice(0, maxLines).join("\n").slice(0, 30_000);
}

export async function suggestExportProfile(fileName: string, csv: string, actor: Actor): Promise<string> {
  const sample = sampleOf(csv);
  const [existing, accounts] = await Promise.all([loadProfiles(), prisma.fleetAccount.findMany()]);
  const codes = accounts.map((a) => a.code);
  const { value, model } = await ask(
    "export_profile",
    profileSchema,
    ProfileAnswer,
    `A fuel-management-system CSV export (file name "${fileName}") is not recognised. First lines:\n${sample}\n\n` +
      `Existing format, for reference (meaning of each field): ${json(RPS_PROFILE)}\nExisting format codes: ${existing.map((p) => p.code).join(", ")}\n` +
      `Fleet group codes (must be one of these): ${codes.join(", ")}\n\n` +
      `Return a format for this export, with a short UPPER_CASE code naming the system it comes from. ` +
      `headerSignature = several header names that together identify this export. Column names must be copied exactly from the header row. ` +
      `If the export has separate dispensed (in/credit) and reversed (out/debit) litre columns, use creditLitres and debitLitres (litres = credit minus debit) so reversals count negative; use the single litres column only when there is just one. ` +
      `Supported timestamps: "datetime" = one column like 2026-12-01 13:02:33; "dateAndTime" = a YYYY-MM-DD date column plus a time column like "15-17 pm". ` +
      `The timestamp must be the moment the fuel was dispensed (suppliers bill by that day). Litres: one litres column, or credit minus debit columns. ` +
      `Fleet group: a column whose values map to the codes above, and/or file-name tokens. Use null where not applicable.`,
  );
  const { reasoning, ...answer } = value;
  // The code is only an identifier: the system makes it unique rather than trusting the AI to.
  const profile = toProfile({ ...answer, reasoning, code: uniqueCode(answer.code, (await prisma.exportProfile.findMany({ select: { code: true } })).map((x) => x.code)) });
  const check = verifyProfile(profile, sample, fileName, existing, codes);
  return store("EXPORT_PROFILE", fileName, `Export format for "${fileName}"`, { profile, fileName, sample }, reasoning, check, model, actor);
}

/* ================= decide ================= */

/** Re-run the deterministic check against today's data (the AI part of a layout check is reused). */
export async function recheckSuggestion(id: string): Promise<CheckResult> {
  const s = await prisma.aiSuggestion.findUniqueOrThrow({ where: { id } });
  const kind = s.kind as SuggestionKind;
  if (kind === "CATEGORY_RULE") {
    const [ref, all] = await Promise.all([loadReferenceData(), allTransactions()]);
    const subject = uncategorisedSubject(s.subject, ref, all);
    if (!subject.length) return { ok: false, messages: [{ level: "error", text: "Nothing left to fix: these transactions are already categorised" }] };
    return verifyCategoryRule(CategoryRuleProposal.parse(s.proposal), ref, all, subject);
  }
  if (kind === "DEPOT_MAPPING") {
    const [ref, all] = await Promise.all([loadReferenceData(), allTransactions()]);
    const subject = unmappedSubject(s.subject, ref, all);
    if (!subject.length) return { ok: false, messages: [{ level: "error", text: "Nothing left to fix: this depot is already mapped" }] };
    const k = parseDepotKey(s.subject);
    return verifyDepotMapping(DepotMappingProposal.parse(s.proposal), k, ref, all, subject);
  }
  if (kind === "INVOICE_SETUP") {
    const [ref, invoices] = await Promise.all([loadReferenceData(), activeInvoices()]);
    const inv = invoices.find((i) => i.id === s.subject);
    if (!inv) return { ok: false, messages: [{ level: "error", text: "The invoice is no longer pending or confirmed" }] };
    if (resolveInvoice(inv, ref).ok) return { ok: false, messages: [{ level: "error", text: "Nothing left to fix: the invoice is already recognised" }] };
    return verifyInvoiceSetup(InvoiceSetupProposal.parse(s.proposal), ref, inv, invoices.filter((o) => o.id !== inv.id));
  }
  if (kind === "INVOICE_TEMPLATE") {
    const p = s.proposal as unknown as TemplateSuggestion;
    const f = await prisma.invoicePageFailure.findUnique({ where: { id: s.subject } });
    if (!f || f.resolved) return { ok: false, messages: [{ level: "error", text: "Nothing left to fix: the page has already been resolved" }] };
    const file = await prisma.importFile.findUniqueOrThrow({ where: { id: p.importFileId } });
    return checkTemplate(p, await extractPdfText(new Uint8Array(await readStoredFile(file.storedPath))));
  }
  const p = s.proposal as unknown as { profile: ExportProfile; fileName: string; sample: string };
  const [existing, accounts] = await Promise.all([loadProfiles(), prisma.fleetAccount.findMany()]);
  return verifyProfile(p.profile, p.sample, p.fileName, existing, accounts.map((a) => a.code));
}

/** Re-run the check and store the fresh result (shown on the suggestions page). */
export async function refreshCheck(id: string): Promise<CheckResult> {
  const check = await recheckSuggestion(id);
  await prisma.aiSuggestion.update({ where: { id }, data: { check: check as object } });
  return check;
}

const slug = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "NEW";
async function freeId(base: string, taken: (id: string) => Promise<boolean>) {
  let id = slug(base);
  for (let n = 2; await taken(id); n++) id = `${slug(base)}_${n}`;
  return id;
}

export async function applySuggestion(id: string, actor: Actor): Promise<string> {
  const s = await prisma.aiSuggestion.findUniqueOrThrow({ where: { id } });
  if (s.status !== "OPEN") throw new Error("This suggestion has already been decided");
  const check = await recheckSuggestion(id);
  if (!check.ok) {
    await prisma.aiSuggestion.update({ where: { id }, data: { check: check as object } });
    throw new Error(`The suggestion no longer passes its checks: ${check.messages.filter((m) => m.level === "error").map((m) => m.text).join("; ")}`);
  }
  let message = "Applied";
  const kind = s.kind as SuggestionKind;
  if (kind === "CATEGORY_RULE") {
    const p = CategoryRuleProposal.parse(s.proposal);
    const last = await prisma.categoryRule.aggregate({ _max: { sortOrder: true } });
    const row = await prisma.categoryRule.create({ data: { ...p, sortOrder: (last._max.sortOrder ?? 0) + 1 } });
    await audit(actor, "CATEGORY_RULE_CREATED", "CategoryRule", row.id, { ...p, fromAiSuggestion: id });
    message = "Category rule added. Re-run affected batches to use it.";
  } else if (kind === "DEPOT_MAPPING") {
    const p = DepotMappingProposal.parse(s.proposal);
    const k = parseDepotKey(s.subject);
    const data = { profileCode: k.profileCode, depotValue: k.depot, fleetGroup: p.fleetGroup, siteId: p.siteId, accountId: p.accountId, exclude: false, excludeReason: null };
    const row = await prisma.mappingRule.create({ data });
    await audit(actor, "MAPPING_CREATED", "MappingRule", row.id, { ...data, fromAiSuggestion: id });
    message = "Depot mapping added. Re-run affected batches to use it.";
  } else if (kind === "INVOICE_SETUP") {
    const p = InvoiceSetupProposal.parse(s.proposal);
    // Writes exactly what applyInvoiceSetup() (the checked version) does, nothing more.
    await prisma.$transaction(async (tx) => {
      let supplierId = p.supplier.supplierId;
      if (p.supplier.action === "new") {
        supplierId = await freeId(p.supplier.newName!, async (x) => !!(await tx.supplier.findUnique({ where: { id: x } })));
        await tx.supplier.create({ data: { id: supplierId, name: p.supplier.newName!, nameAliases: [], vatNumbers: [] } });
      }
      const sup = await tx.supplier.findUniqueOrThrow({ where: { id: supplierId! } });
      const alias = p.supplier.addNameAlias ? norm(p.supplier.addNameAlias) : null;
      const vat = p.supplier.addVatNumber?.replace(/\s/g, "") || null;
      await tx.supplier.update({
        where: { id: sup.id },
        data: {
          nameAliases: alias && !sup.nameAliases.map(norm).includes(alias) ? [...sup.nameAliases, alias] : sup.nameAliases,
          vatNumbers: vat && !sup.vatNumbers.includes(vat) ? [...sup.vatNumbers, vat] : sup.vatNumbers,
        },
      });
      if (p.site.action !== "none") {
        let siteId = p.site.siteId;
        if (p.site.action === "new") {
          siteId = await freeId(p.site.newName!, async (x) => !!(await tx.site.findUnique({ where: { id: x } })));
          await tx.site.create({ data: { id: siteId, name: p.site.newName!, supplierId: sup.id, invoiceReferenceTokens: [], invoiceDescriptionTokens: [] } });
        }
        const site = await tx.site.findUniqueOrThrow({ where: { id: siteId! } });
        const rt = p.site.addReferenceToken ? norm(p.site.addReferenceToken) : null;
        const dt = p.site.addDescriptionToken ? norm(p.site.addDescriptionToken) : null;
        await tx.site.update({
          where: { id: site.id },
          data: {
            invoiceReferenceTokens: rt && !site.invoiceReferenceTokens.map(norm).includes(rt) ? [...site.invoiceReferenceTokens, rt] : site.invoiceReferenceTokens,
            invoiceDescriptionTokens: dt && !site.invoiceDescriptionTokens.map(norm).includes(dt) ? [...site.invoiceDescriptionTokens, dt] : site.invoiceDescriptionTokens,
          },
        });
      }
      if (p.account.accountId && p.account.addCustomerAlias) {
        const acc = await tx.fleetAccount.findUniqueOrThrow({ where: { id: p.account.accountId } });
        const ca = norm(p.account.addCustomerAlias);
        if (!acc.invoiceCustomerAliases.map(norm).includes(ca)) await tx.fleetAccount.update({ where: { id: acc.id }, data: { invoiceCustomerAliases: [...acc.invoiceCustomerAliases, ca] } });
      }
    });
    await audit(actor, "INVOICE_SETUP_APPLIED", "Invoice", s.subject, { ...p, fromAiSuggestion: id });
    message = "Set-up applied. Check the new records under Reference data (a new site also needs a depot mapping and contract prices).";
  } else if (kind === "INVOICE_TEMPLATE") {
    const p = s.proposal as unknown as TemplateSuggestion;
    const last = await prisma.invoiceTemplate.aggregate({ _max: { sortOrder: true } });
    await prisma.invoiceTemplate.create({ data: { code: p.template.code, name: p.template.name, config: p.template as object, active: true, sortOrder: (last._max.sortOrder ?? 0) + 1 } });
    await audit(actor, "TEMPLATE_SAVED", "InvoiceTemplate", p.template.code, { ...p.template, fromAiSuggestion: id });
    const r = await rereadUnreadPages(p.importFileId, actor);
    message = `Layout added. Re-read the file: ${r.created.length} invoice(s) stored (${r.created.join(", ") || "none"}); they go through the usual checks and review.${r.stillUnread.length ? ` Pages still unread: ${r.stillUnread.join(", ")}.` : ""}`;
  } else {
    const p = s.proposal as unknown as { profile: ExportProfile };
    await prisma.exportProfile.create({ data: { code: p.profile.code, name: p.profile.name, config: p.profile as object, active: true } });
    await audit(actor, "PROFILE_SAVED", "ExportProfile", p.profile.code, { ...p.profile, fromAiSuggestion: id });
    message = `Export format ${p.profile.code} added. Upload the file again to import it.`;
  }
  await prisma.aiSuggestion.update({ where: { id }, data: { status: "APPLIED", check: check as object, decidedBy: actor.username, decidedAt: new Date() } });
  await audit(actor, "AI_SUGGESTION_APPLIED", "AiSuggestion", id, { kind, subject: s.subject });
  return message;
}

export async function dismissSuggestion(id: string, note: string, actor: Actor) {
  const s = await prisma.aiSuggestion.findUniqueOrThrow({ where: { id } });
  if (s.status !== "OPEN") throw new Error("This suggestion has already been decided");
  await prisma.aiSuggestion.update({ where: { id }, data: { status: "DISMISSED", decidedBy: actor.username, decidedAt: new Date(), decideNote: note || null } });
  await audit(actor, "AI_SUGGESTION_DISMISSED", "AiSuggestion", id, { kind: s.kind, subject: s.subject, note });
}

export { depotKey };
