/**
 * Resolve raw transactions and invoices onto configured reference data
 * (supplier, site, fleet account). Pure functions; every failure is reported
 * with a human-readable reason, never guessed.
 */
import type { FuelTransaction, Invoice, IsoDate, ReferenceData } from "@/lib/domain/types";
import { parseDmyDate } from "@/lib/ingest/invoice/template";

export const norm = (s: string): string => s.toUpperCase().replace(/\s+/g, " ").trim();

export type TransactionResolution =
  | { kind: "MAPPED"; supplierId: string; siteId: string; accountId: string; ruleId: string }
  | { kind: "EXCLUDED"; ruleId: string; reason: string }
  | { kind: "UNMAPPED"; reason: string };

export function resolveTransaction(t: FuelTransaction, ref: ReferenceData): TransactionResolution {
  const depot = norm(t.depot);
  const candidates = ref.mappingRules.filter(
    (r) => r.profileCode === t.profileCode && norm(r.depotValue) === depot && (r.fleetGroup === null || r.fleetGroup === t.fleetGroup),
  );
  // A fleet-group-specific rule beats a generic one.
  const specific = candidates.filter((r) => r.fleetGroup !== null);
  const pool = specific.length ? specific : candidates;
  if (pool.length === 0) {
    return { kind: "UNMAPPED", reason: `No mapping for ${t.profileCode} depot "${t.depot}"${t.fleetGroup ? ` (${t.fleetGroup})` : ""}` };
  }
  if (pool.length > 1) {
    return { kind: "UNMAPPED", reason: `${pool.length} mapping rules match ${t.profileCode} depot "${t.depot}"; rules are ambiguous` };
  }
  const rule = pool[0]!;
  if (rule.exclude) return { kind: "EXCLUDED", ruleId: rule.id, reason: rule.excludeReason ?? "Excluded by mapping rule" };

  const site = ref.sites.find((s) => s.id === rule.siteId);
  if (!site) return { kind: "UNMAPPED", reason: `Mapping rule ${rule.id} points to an unknown site` };
  let accountId = rule.accountId;
  if (!accountId) {
    if (!t.fleetGroup) return { kind: "UNMAPPED", reason: "Transaction has no fleet group and the rule names no account" };
    const acct = ref.accounts.find((a) => a.code === t.fleetGroup);
    if (!acct) return { kind: "UNMAPPED", reason: `No fleet account with code ${t.fleetGroup}` };
    accountId = acct.id;
  }
  return { kind: "MAPPED", supplierId: site.supplierId, siteId: site.id, accountId, ruleId: rule.id };
}

export interface ReferenceParts {
  label: string;
  date: IsoDate | null;
}

/** "MARKMAN RR - 23/11/2026" -> { label: "MARKMAN RR", date: "2026-11-23" } */
export function splitReference(reference: string): ReferenceParts {
  const r = norm(reference);
  const m = /^(.*?)\s*-?\s*(\d{1,2}\/\d{1,2}\/\d{4})$/.exec(r);
  if (m) return { label: m[1]!.replace(/\s*-\s*$/, "").trim(), date: parseDmyDate(m[2]!) };
  return { label: r.replace(/\s*-\s*$/, "").trim(), date: null };
}

export type InvoiceResolution =
  | { ok: true; supplierId: string; siteId: string; accountId: string; referenceDate: IsoDate | null }
  | { ok: false; errors: string[]; supplierId: string | null; siteId: string | null; accountId: string | null };

export function resolveInvoice(inv: Invoice, ref: ReferenceData): InvoiceResolution {
  const errors: string[] = [];

  // Supplier: VAT number is authoritative; the printed name must not contradict it.
  const vat = inv.supplierVatNumber?.replace(/\s/g, "") ?? null;
  const byVat = vat ? ref.suppliers.filter((s) => s.vatNumbers.includes(vat)) : [];
  const byName = ref.suppliers.filter((s) => s.nameAliases.map(norm).includes(norm(inv.supplierName)));
  let supplierId: string | null = null;
  if (byVat.length === 1) {
    supplierId = byVat[0]!.id;
    if (byName.length && !byName.some((s) => s.id === supplierId)) {
      errors.push(`Supplier VAT ${vat} belongs to ${byVat[0]!.name} but the name "${inv.supplierName}" belongs to another supplier`);
    }
  } else if (byVat.length > 1) {
    errors.push(`Supplier VAT ${vat} is configured on more than one supplier`);
  } else if (byName.length === 1) {
    supplierId = byName[0]!.id;
  } else {
    errors.push(`Unknown supplier "${inv.supplierName}"${vat ? ` (VAT ${vat})` : ""}`);
  }

  // Site: reference label first, then line description tokens.
  let siteId: string | null = null;
  const refParts = splitReference(inv.reference);
  if (supplierId) {
    const sites = ref.sites.filter((s) => s.supplierId === supplierId);
    const byRef = sites.filter((s) => s.invoiceReferenceTokens.map(norm).includes(refParts.label));
    if (byRef.length === 1) {
      siteId = byRef[0]!.id;
    } else {
      const descriptions = inv.lines.map((l) => norm(l.description));
      const byDesc = sites.filter((s) => s.invoiceDescriptionTokens.some((tok) => descriptions.every((d) => d.includes(norm(tok)))));
      if (byDesc.length === 1) siteId = byDesc[0]!.id;
      else errors.push(`Cannot identify the site from reference "${inv.reference}" or the line description`);
    }
  }

  // Account: customer name alias.
  const accounts = ref.accounts.filter((a) => a.invoiceCustomerAliases.map(norm).includes(norm(inv.customerName)));
  let accountId: string | null = null;
  if (accounts.length === 1) accountId = accounts[0]!.id;
  else if (accounts.length > 1) errors.push(`Customer "${inv.customerName}" matches more than one fleet account`);
  else errors.push(`Unknown customer "${inv.customerName}"`);

  if (errors.length || !supplierId || !siteId || !accountId) return { ok: false, errors, supplierId, siteId, accountId };
  return { ok: true, supplierId, siteId, accountId, referenceDate: refParts.date };
}
