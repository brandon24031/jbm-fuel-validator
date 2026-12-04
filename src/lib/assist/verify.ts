/**
 * Deterministic checks for AI-drafted set-up changes.
 *
 * The AI only drafts. Before a person can apply a draft, the system re-runs the
 * real resolution / categorisation / parsing / import code with the draft in
 * place and proves that (a) it fixes the item it was drafted for and (b) it
 * changes nothing else. These functions are pure so they are unit tested.
 */
import { z } from "zod";
import { sum } from "@/lib/money";
import { contractPriceExists } from "./contract";
import type { CategoryRule, FuelTransaction, Invoice, MappingRule, ReferenceData } from "@/lib/domain/types";
import { categorize, UNCATEGORISED } from "@/lib/reconcile/categorize";
import { resolveInvoice, resolveTransaction, norm } from "@/lib/reconcile/resolve";
import { parseInvoicePages } from "@/lib/ingest/invoice";
import type { PageText } from "@/lib/ingest/invoice/pdfText";
import type { InvoiceTemplate } from "@/lib/ingest/invoice/template";
import { checkInvoiceArithmetic } from "@/lib/ingest/invoice/checks";
import { compareWithAiRead, type AiInvoice } from "@/lib/ingest/invoice/crosscheck";
import { detectProfile, importTransactionsCsv, type ExportProfile } from "@/lib/ingest/csv/profiles";
import { parseCsv } from "@/lib/ingest/csv/parse";

export type CheckLevel = "ok" | "warn" | "error";
export interface CheckResult {
  ok: boolean;
  messages: { level: CheckLevel; text: string }[];
  /** Small table shown to the person deciding (header row first). */
  preview?: string[][];
}

class Check {
  messages: CheckResult["messages"] = [];
  preview?: string[][];
  ok(text: string) { this.messages.push({ level: "ok", text }); }
  warn(text: string) { this.messages.push({ level: "warn", text }); }
  error(text: string) { this.messages.push({ level: "error", text }); }
  done(): CheckResult { return { ok: !this.messages.some((m) => m.level === "error"), messages: this.messages, preview: this.preview }; }
}

const sumLitres = (ts: FuelTransaction[]) => sum(ts.map((t) => t.litres)).toFixed(2);

/* ---------------- 1. category rule for an uncategorised vehicle ---------------- */

export const CategoryRuleProposal = z.object({
  field: z.enum(["fleetGroup", "vehicle", "registration", "depot"]),
  operator: z.enum(["equals", "startsWith", "contains"]),
  value: z.string().trim().min(1),
  categoryId: z.string().min(1),
});
export type CategoryRuleProposal = z.infer<typeof CategoryRuleProposal>;

export function verifyCategoryRule(p: CategoryRuleProposal, ref: ReferenceData, all: FuelTransaction[], subject: FuelTransaction[]): CheckResult {
  const c = new Check();
  const cat = ref.categories.find((x) => x.id === p.categoryId);
  if (!cat) {
    c.error(`Category "${p.categoryId}" does not exist`);
    return c.done();
  }
  // New rules go last, so they can only ever pick up transactions no existing rule covers.
  const rule: CategoryRule = { id: "__draft__", ...p };
  const after: ReferenceData = { ...ref, categoryRules: [...ref.categoryRules, rule] };
  const missed = subject.filter((t) => categorize(t, after).categoryId !== p.categoryId);
  if (missed.length) c.error(`The rule does not cover ${missed.length} of the ${subject.length} transactions it is for`);
  else c.ok(`Places all ${subject.length} transactions (${sumLitres(subject)} L) in ${cat.name}`);

  const subjectIds = new Set(subject.map((t) => t.id));
  const changed = all.filter((t) => categorize(t, ref).categoryId !== categorize(t, after).categoryId);
  const recategorised = changed.filter((t) => categorize(t, ref).categoryId !== UNCATEGORISED);
  if (recategorised.length) c.error(`Would move ${recategorised.length} already-categorised transactions to another category`);
  else c.ok("Does not change the category of any other transaction");
  const extra = changed.filter((t) => !subjectIds.has(t.id));
  if (extra.length) {
    const names = [...new Set(extra.map((t) => t.vehicle))].slice(0, 8);
    c.warn(`Also places ${extra.length} other uncategorised transactions in ${cat.name}: ${names.join(", ")}${extra.length > names.length ? ", …" : ""}`);
  }
  return c.done();
}

/* ---------------- 2. depot mapping for an unmapped depot ---------------- */

export const DepotMappingProposal = z.object({
  siteId: z.string().min(1),
  /** null = bill to the transaction's own fleet group */
  accountId: z.string().nullable(),
  /** null = any fleet group */
  fleetGroup: z.string().nullable(),
});
export type DepotMappingProposal = z.infer<typeof DepotMappingProposal>;

export function verifyDepotMapping(
  p: DepotMappingProposal,
  subjectKey: { profileCode: string; depot: string },
  ref: ReferenceData,
  all: FuelTransaction[],
  subject: FuelTransaction[],
): CheckResult {
  const c = new Check();
  const site = ref.sites.find((s) => s.id === p.siteId);
  if (!site) c.error(`Site "${p.siteId}" does not exist`);
  if (p.accountId && !ref.accounts.some((a) => a.id === p.accountId)) c.error(`Account "${p.accountId}" does not exist`);
  if (!site || c.messages.length) return c.done();

  const rule: MappingRule = { id: "__draft__", profileCode: subjectKey.profileCode, depotValue: subjectKey.depot, fleetGroup: p.fleetGroup, siteId: p.siteId, accountId: p.accountId, exclude: false };
  const after: ReferenceData = { ...ref, mappingRules: [...ref.mappingRules, rule] };
  const results = subject.map((t) => ({ t, r: resolveTransaction(t, after) }));
  const failed = results.filter((x) => x.r.kind !== "MAPPED");
  if (failed.length) {
    c.error(`${failed.length} of ${subject.length} transactions would still not be mapped: ${failed[0]!.r.kind === "UNMAPPED" ? failed[0]!.r.reason : "excluded"}`);
  } else {
    const byAccount = new Map<string, FuelTransaction[]>();
    for (const { t, r } of results) if (r.kind === "MAPPED") byAccount.set(r.accountId, [...(byAccount.get(r.accountId) ?? []), t]);
    for (const [acc, ts] of byAccount) {
      const name = ref.accounts.find((a) => a.id === acc)?.name ?? acc;
      c.ok(`Maps ${ts.length} transactions (${sumLitres(ts)} L) to ${site.name} / ${name}`);
      const dates = [...new Set(ts.map((t) => t.businessDate))];
      const noPrice = dates.filter((d) => !contractPriceExists(ref, site.id, acc, d));
      if (noPrice.length) c.warn(`No contract price for ${site.name} / ${name} on ${noPrice.length} of the dates; those groups will be flagged NO_CONTRACT_PRICE`);
    }
  }
  const subjectIds = new Set(subject.map((t) => t.id));
  const changedOthers = all.filter((t) => !subjectIds.has(t.id) && JSON.stringify(resolveTransaction(t, ref)) !== JSON.stringify(resolveTransaction(t, after)));
  // Unmapped rows of the same depot (e.g. another fleet group) getting mapped too is expected; touching mapped or excluded rows is not.
  const remapped = changedOthers.filter((t) => resolveTransaction(t, ref).kind !== "UNMAPPED");
  if (remapped.length) c.error(`Would change how ${remapped.length} already-mapped or excluded transactions are mapped`);
  else c.ok("Does not change the mapping of any already-mapped or excluded transaction");
  const alsoMapped = changedOthers.filter((t) => resolveTransaction(t, ref).kind === "UNMAPPED");
  if (alsoMapped.length) {
    const groups = [...new Set(alsoMapped.map((t) => t.fleetGroup ?? "none"))];
    c.warn(`Also maps ${alsoMapped.length} other unmapped transactions (${sumLitres(alsoMapped)} L) of depots matching "${subjectKey.depot}", fleet group(s) ${groups.join(", ")}`);
  }
  return c.done();
}

/* ---------------- 3. supplier / site / customer set-up for an unresolved invoice ---------------- */

export const InvoiceSetupProposal = z.object({
  supplier: z.object({
    action: z.enum(["existing", "new"]),
    supplierId: z.string().nullable(),
    newName: z.string().nullable(),
    addNameAlias: z.string().nullable(),
    addVatNumber: z.string().nullable(),
  }),
  site: z.object({
    action: z.enum(["existing", "new", "none"]),
    siteId: z.string().nullable(),
    newName: z.string().nullable(),
    addReferenceToken: z.string().nullable(),
    addDescriptionToken: z.string().nullable(),
  }),
  account: z.object({
    accountId: z.string().nullable(),
    addCustomerAlias: z.string().nullable(),
  }),
});
export type InvoiceSetupProposal = z.infer<typeof InvoiceSetupProposal>;

export const NEW_SUPPLIER_ID = "__new_supplier__";
export const NEW_SITE_ID = "__new_site__";

/** Apply the proposal to a copy of the reference data (new records get placeholder ids). */
export function applyInvoiceSetup(p: InvoiceSetupProposal, ref: ReferenceData): ReferenceData {
  const up = (s: string | null) => (s ? norm(s) : null);
  let suppliers = ref.suppliers.map((s) => ({ ...s, nameAliases: [...s.nameAliases], vatNumbers: [...s.vatNumbers] }));
  let supplierId = p.supplier.supplierId;
  if (p.supplier.action === "new") {
    supplierId = NEW_SUPPLIER_ID;
    suppliers = [...suppliers, { id: NEW_SUPPLIER_ID, name: p.supplier.newName ?? "New supplier", nameAliases: [], vatNumbers: [] }];
  }
  const sup = suppliers.find((s) => s.id === supplierId);
  if (sup) {
    const alias = up(p.supplier.addNameAlias);
    if (alias && !sup.nameAliases.map(norm).includes(alias)) sup.nameAliases.push(alias);
    const vat = p.supplier.addVatNumber?.replace(/\s/g, "");
    if (vat && !sup.vatNumbers.includes(vat)) sup.vatNumbers.push(vat);
  }
  let sites = ref.sites.map((s) => ({ ...s, invoiceReferenceTokens: [...s.invoiceReferenceTokens], invoiceDescriptionTokens: [...s.invoiceDescriptionTokens] }));
  let siteId = p.site.siteId;
  if (p.site.action === "new" && supplierId) {
    siteId = NEW_SITE_ID;
    sites = [...sites, { id: NEW_SITE_ID, supplierId, name: p.site.newName ?? "New site", invoiceReferenceTokens: [], invoiceDescriptionTokens: [] }];
  }
  const site = p.site.action === "none" ? undefined : sites.find((s) => s.id === siteId);
  if (site) {
    const rt = up(p.site.addReferenceToken);
    if (rt && !site.invoiceReferenceTokens.map(norm).includes(rt)) site.invoiceReferenceTokens.push(rt);
    const dt = up(p.site.addDescriptionToken);
    if (dt && !site.invoiceDescriptionTokens.map(norm).includes(dt)) site.invoiceDescriptionTokens.push(dt);
  }
  const accounts = ref.accounts.map((a) => ({ ...a, invoiceCustomerAliases: [...a.invoiceCustomerAliases] }));
  const acc = accounts.find((a) => a.id === p.account.accountId);
  const ca = up(p.account.addCustomerAlias);
  if (acc && ca && !acc.invoiceCustomerAliases.map(norm).includes(ca)) acc.invoiceCustomerAliases.push(ca);
  return { ...ref, suppliers, sites, accounts };
}

export function verifyInvoiceSetup(p: InvoiceSetupProposal, ref: ReferenceData, invoice: Invoice, others: Invoice[]): CheckResult {
  const c = new Check();
  if (p.supplier.action === "existing" && !ref.suppliers.some((s) => s.id === p.supplier.supplierId)) c.error(`Supplier "${p.supplier.supplierId}" does not exist`);
  if (p.supplier.action === "new" && !p.supplier.newName?.trim()) c.error("A new supplier needs a name");
  if (p.site.action === "existing" && !ref.sites.some((s) => s.id === p.site.siteId)) c.error(`Site "${p.site.siteId}" does not exist`);
  if (p.site.action === "new" && !p.site.newName?.trim()) c.error("A new site needs a name");
  if (p.account.accountId && !ref.accounts.some((a) => a.id === p.account.accountId)) c.error(`Account "${p.account.accountId}" does not exist`);
  if (c.messages.length) return c.done();

  const after = applyInvoiceSetup(p, ref);
  const r = resolveInvoice(invoice, after);
  if (!r.ok) {
    c.error(`The invoice would still not be recognised: ${r.errors.join("; ")}`);
  } else {
    const name = (list: { id: string; name: string }[], id: string) => (id === NEW_SUPPLIER_ID ? `${p.supplier.newName} (new)` : id === NEW_SITE_ID ? `${p.site.newName} (new)` : (list.find((x) => x.id === id)?.name ?? id));
    c.ok(`Invoice ${invoice.number} is recognised as ${name(after.suppliers, r.supplierId)} / ${name(after.sites, r.siteId)} / ${name(after.accounts, r.accountId)}`);
    if (r.siteId === NEW_SITE_ID || !ref.mappingRules.some((m) => m.siteId === r.siteId)) c.warn("No export depot is mapped to this site yet: its fuel transactions will show as unmapped until a depot mapping is added");
    if (!contractPriceExists(ref, r.siteId, r.accountId, invoice.date)) c.warn("There is no contract price for this site and account on the invoice date; it will be flagged NO_CONTRACT_PRICE until one is added");
  }
  const changed = others.filter((o) => JSON.stringify(resolveInvoice(o, ref)) !== JSON.stringify(resolveInvoice(o, after)));
  const broke = changed.filter((o) => resolveInvoice(o, ref).ok);
  if (broke.length) c.error(`Would change how ${broke.length} other invoices are recognised (e.g. ${broke[0]!.number})`);
  else c.ok("Does not change how any other invoice is recognised");
  const fixed = changed.filter((o) => !resolveInvoice(o, ref).ok && resolveInvoice(o, after).ok);
  if (fixed.length) c.ok(`Also makes ${fixed.length} other unrecognised invoices recognisable`);
  return c.done();
}

/* ---------------- 4. invoice PDF layout (template) ---------------- */

const label = z.string().min(1);
export const TemplateProposal = z.object({
  code: z.string().regex(/^[A-Z0-9_]+$/),
  name: z.string().min(1),
  titles: z.array(label).min(1),
  copyTitles: z.array(label),
  header: z.object({ number: label, reference: label, date: label, dueDate: label, page: label, stopLabels: z.array(label) }),
  parties: z.object({ from: label, to: label, supplierVat: label, customerVat: label }),
  columns: z.object({ description: label, quantity: label, unitPrice: label, discount: label, vat: label, exclTotal: label, inclTotal: label }),
  totals: z.object({ discount: label, exclusive: label, vat: label, subTotal: label, grandTotal: label }),
  columnTolerance: z.number().min(0).max(60),
  wrapDistance: z.number().min(0).max(60),
});

/**
 * Parse the whole PDF with the existing layouts plus the draft (tried last).
 * The draft must read the target page(s), the result must pass the arithmetic
 * checks and agree field by field with an independent AI read, and every page
 * the existing layouts already read must read exactly as before.
 */
export function verifyTemplate(
  draft: InvoiceTemplate,
  pages: PageText[],
  existing: InvoiceTemplate[],
  targetPage: number,
  aiRead: AiInvoice[] | null,
): CheckResult {
  const c = new Check();
  if (existing.some((t) => t.code === draft.code)) c.error(`A layout with code ${draft.code} already exists`);
  const before = parseInvoicePages(pages, "check", existing);
  const after = parseInvoicePages(pages, "check", [...existing, draft]);
  const inv = after.invoices.find((i) => i.sourcePages.includes(targetPage));
  if (!inv) {
    const o = after.pages.find((p) => p.pageNumber === targetPage);
    c.error(`The draft layout cannot read page ${targetPage}: ${o && "errors" in o ? o.errors.join("; ") : "no invoice found"}`);
    return c.done();
  }
  c.ok(`Reads invoice ${inv.number} (${inv.date}) from page${inv.sourcePages.length > 1 ? "s" : ""} ${inv.sourcePages.join(", ")}: ${inv.lines.length} line(s), total ${inv.grandTotal.toFixed(inv.amountDecimals)}`);
  const arithmetic = checkInvoiceArithmetic(inv);
  if (arithmetic.length) c.error(`The figures read do not add up: ${arithmetic.map((a) => a.message).join("; ")}`);
  else c.ok("Quantity × price, line totals, VAT and grand total all add up");
  if (aiRead === null) c.error("The independent AI read of the page was not available, so the result cannot be confirmed");
  else {
    const diffs = compareWithAiRead(inv, aiRead);
    if (diffs.length) c.error(`The independent AI read disagrees: ${diffs.map((d) => `${d.field} (layout ${d.stored}, AI ${d.ai})`).join("; ")}`);
    else c.ok("An independent AI read of the page agrees on every field");
  }
  const key = (i: Invoice) => JSON.stringify([i.sourcePages, i.number, i.date, i.grandTotal.toFixed(), i.lines.map((l) => [l.quantity.toFixed(), l.unitPrice.toFixed(), l.exclTotal.toFixed()])]);
  const beforeKeys = new Set(before.invoices.map(key));
  const lost = before.invoices.filter((b) => !after.invoices.some((a) => key(a) === key(b)));
  if (lost.length) c.error(`Would change how ${lost.length} page(s) already read by the existing layouts are read`);
  else c.ok("Pages already read by the existing layouts read exactly as before");
  const gained = after.invoices.filter((a) => !beforeKeys.has(key(a)));
  if (gained.length > 1) c.ok(`Also reads ${gained.length - 1} other unread invoice(s) in this file`);
  c.preview = [
    ["Line", "Description", "Quantity", "Price", "Excl.", "Incl."],
    ...inv.lines.map((l) => [String(l.lineNo), l.description, l.quantity.toFixed(), l.unitPrice.toFixed(), l.exclTotal.toFixed(), l.inclTotal.toFixed()]),
  ];
  return c.done();
}

/* ---------------- 5. CSV export format (profile) ---------------- */

export function verifyProfile(draft: ExportProfile, sampleCsv: string, fileName: string, existing: ExportProfile[], accountCodes: string[]): CheckResult {
  const c = new Check();
  if (existing.some((p) => p.code === draft.code)) c.error(`An export profile with code ${draft.code} already exists`);
  let headers: string[] = [];
  try {
    headers = (parseCsv(sampleCsv)[0] ?? []).map((h) => h.trim());
  } catch (e) {
    c.error(`The sample is not valid CSV: ${(e as Error).message}`);
    return c.done();
  }
  const missingSig = draft.headerSignature.filter((h) => !headers.includes(h));
  if (missingSig.length) c.error(`The recognition headers are not all in the file: ${missingSig.join(", ")}`);
  const cols = [...Object.values(draft.columns), draft.fleetGroup.column].filter((x): x is string => !!x);
  const ts = [draft.timestamp, draft.altTimestamp].flatMap((t) => (!t ? [] : t.kind === "datetime" ? [t.column] : [t.dateColumn, t.timeColumn]));
  const unknown = [...cols, ...ts].filter((x) => !headers.includes(x));
  if (unknown.length) c.error(`Columns not in the file: ${[...new Set(unknown)].join(", ")}`);
  const badCodes = [...Object.values(draft.fleetGroup.valueMap), ...Object.values(draft.fleetGroup.filenameTokens)].filter((x) => !accountCodes.includes(x));
  if (badCodes.length) c.error(`Fleet groups that are not account codes: ${[...new Set(badCodes)].join(", ")}`);
  if (c.messages.length) return c.done();

  const detected = detectProfile(headers, [...existing, draft]);
  if (detected?.code !== draft.code) c.error("The header row does not identify this format uniquely (another profile also matches)");
  else c.ok("The file's header row is recognised as this format, and only this format");
  for (const p of existing) if (detectProfile(p.headerSignature, [...existing, draft])?.code !== p.code) c.error(`Files of the existing format ${p.code} would no longer be recognised uniquely`);

  const r = importTransactionsCsv(sampleCsv, { fileName, profile: draft });
  const errors = r.issues.filter((i) => i.severity === "ERROR");
  const rows = r.transactions.length + r.skipped.length + errors.length;
  if (errors.length) c.error(`${errors.length} of ${rows} sample rows cannot be read: ${errors.slice(0, 3).map((e) => `line ${e.row}: ${e.message}`).join("; ")}`);
  else c.ok(`All ${rows} sample rows read: ${r.transactions.length} fuel transactions${r.skipped.length ? `, ${r.skipped.length} other rows skipped by type` : ""}`);
  const noGroup = r.transactions.filter((t) => !t.fleetGroup).length;
  if (noGroup) c.warn(`${noGroup} sample rows have no fleet group; choose one when uploading, or the rows will not map`);
  const warns = r.issues.filter((i) => i.severity === "WARNING" && i.code !== "TYPE_SKIPPED" && i.code !== "FLEET_GROUP_UNKNOWN");
  if (warns.length) c.warn(`${warns.length} warnings, e.g. ${warns[0]!.message}`);
  c.preview = [
    ["Line", "Transaction", "Business day", "Depot", "Fleet group", "Registration", "Litres", "Price", "Amount"],
    ...r.transactions.slice(0, 12).map((t) => [String(t.sourceRow), t.externalId, t.businessDate, t.depot, t.fleetGroup ?? "—", t.registration, t.litres.toFixed(), t.unitPrice.toFixed(), t.amount.toFixed(2)]),
  ];
  return c.done();
}
