/**
 * Reconciliation engine: pure and deterministic, with no I/O.
 *
 *   transactions --resolve--> (supplier, site, account, businessDate, unitPrice) groups
 *   invoices     --resolve--> invoice lines keyed the same way
 *   pair each group with its invoice line, compare litres / price / amount,
 *   explain variances, then prove every record is accounted for exactly once.
 */
import { Decimal, round, sum, withinTolerance, ZERO, fixed } from "@/lib/money";
import type {
  FuelTransaction,
  Invoice,
  InvoiceLine,
  IsoDate,
  ReferenceData,
  ValidationSettings,
} from "@/lib/domain/types";
import { checkInvoiceArithmetic } from "@/lib/ingest/invoice/checks";
import { norm, resolveInvoice, resolveTransaction, type InvoiceResolution, type TransactionResolution } from "./resolve";
import { findSubsets, type Diagnostic } from "./diagnostics";
import { allocate, categorize, UNCATEGORISED } from "./categorize";

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

export interface ReconcileInput {
  period: { from: IsoDate; to: IsoDate };
  scope?: { supplierIds?: string[]; siteIds?: string[] };
  /** All available transactions. Those outside the period are used only as diagnostic context. */
  transactions: FuelTransaction[];
  /** CONFIRMED invoices only (the caller filters by review status). */
  invoices: Invoice[];
  reference: ReferenceData;
  settings: ValidationSettings;
}

export type MatchStatus = "MATCHED" | "PRICE_VARIANCE" | "QTY_VARIANCE" | "AMOUNT_VARIANCE" | "UNINVOICED" | "NO_TRANSACTIONS";
export type MatchIssue = "PRICE" | "CONTRACT_PRICE" | "QTY" | "AMOUNT";

export interface MatchResult {
  key: string;
  businessDate: IsoDate;
  supplierId: string;
  siteId: string;
  accountId: string;
  status: MatchStatus;
  issues: MatchIssue[];
  transactionIds: string[];
  transactionCount: number;
  transactionLitres: Decimal;
  transactionUnitPrice: Decimal | null;
  transactionAmountSum: Decimal;
  /** round(transactionLitres x transactionUnitPrice x (1 - invoice discount), amountDecimals) */
  expectedAmount: Decimal | null;
  amountDecimals: number;
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceLineId: string | null;
  invoiceQuantity: Decimal | null;
  invoiceUnitPrice: Decimal | null;
  invoiceDiscountPercent: Decimal | null;
  invoiceExclTotal: Decimal | null;
  invoiceInclTotal: Decimal | null;
  contractPrice: Decimal | null;
  /** invoice quantity - transaction litres (null when either side is missing) */
  litreVariance: Decimal | null;
  /** invoice excl total - expected amount (null when either side is missing) */
  amountVariance: Decimal | null;
  /** Fuel split of this group's transactions; amounts sum exactly to expectedAmount. */
  categorySplit: CategorySplit[];
  diagnostics: Diagnostic[];
}

export interface CategorySplit {
  categoryId: string;
  transactionCount: number;
  litres: Decimal;
  amount: Decimal;
}

export type ExceptionSeverity = "ERROR" | "WARNING" | "INFO";

export type ExceptionCode =
  | "UNMAPPED_TRANSACTION"
  | "DUPLICATE_TRANSACTION"
  | "ROW_AMOUNT_MISMATCH"
  | "REVERSAL"
  | "INVOICE_UNRESOLVED"
  | "DUPLICATE_INVOICE"
  | "DUPLICATE_INVOICE_CONFLICT"
  | "INVOICE_COPY_ONLY"
  | "INVOICE_ARITHMETIC"
  | "INVOICE_DATE_MISMATCH"
  | "CONTRACT_PRICE_MISMATCH"
  | "NO_CONTRACT_PRICE"
  | "UNCATEGORISED_TRANSACTION"
  | "INVOICE_NOT_CROSS_CHECKED";

export interface BatchException {
  code: ExceptionCode;
  severity: ExceptionSeverity;
  message: string;
  transactionIds?: string[];
  invoiceId?: string;
  invoiceLineIds?: string[];
  matchKey?: string;
  /** True when the referenced records are accounted for by this exception (they appear in no match). */
  holdsRecords: boolean;
}

export interface BatchTotals {
  transactionsInScope: number;
  transactionsMatchedToGroups: number;
  transactionsExcluded: number;
  transactionsUnmapped: number;
  transactionLitres: Decimal;
  transactionAmountSum: Decimal;
  expectedAmount: Decimal;
  invoicesInScope: number;
  invoiceLinesInScope: number;
  invoicedQuantity: Decimal;
  invoicedExclTotal: Decimal;
  invoicedInclTotal: Decimal;
  matched: number;
  variances: number;
  uninvoiced: number;
  noTransactions: number;
  /** invoiced quantity - transaction litres, over all matches */
  netLitreVariance: Decimal;
  /** invoiced excl total - expected amount, over all matches */
  netAmountVariance: Decimal;
  /** Fuel split over all matches, one row per configured category (in configured order). */
  categorySplit: CategorySplit[];
}

export interface BatchResult {
  period: { from: IsoDate; to: IsoDate };
  matches: MatchResult[];
  /** Fuel category assigned to each grouped transaction. */
  transactionCategories: Record<string, string>;
  exceptions: BatchException[];
  excluded: { transactionId: string; reason: string }[];
  totals: BatchTotals;
  integrity: { ok: boolean; failures: string[] };
}

/* ------------------------------------------------------------------ */

const inPeriod = (d: IsoDate, p: { from: IsoDate; to: IsoDate }) => d >= p.from && d <= p.to;

function dayDiff(a: IsoDate, b: IsoDate): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

const SEVERITY_ORDER: Record<ExceptionSeverity, number> = { ERROR: 0, WARNING: 1, INFO: 2 };
const HUNDRED = new Decimal(100);

interface LineRef {
  invoice: Invoice;
  line: InvoiceLine;
}

export function reconcile(rawInput: ReconcileInput): BatchResult {
  // Fix the processing order so the result never depends on the order rows arrive in
  // (e.g. which of two identical invoice copies is counted). Proven by the reversed
  // second run in runBatch and by the golden test.
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const input: ReconcileInput = {
    ...rawInput,
    transactions: [...rawInput.transactions].sort((a, b) => cmp(a.id, b.id) || cmp(a.sourceFile, b.sourceFile) || a.sourceRow - b.sourceRow),
    invoices: [...rawInput.invoices].sort((a, b) => cmp(a.id, b.id)),
  };
  const { period, reference: ref, settings } = input;
  const exceptions: BatchException[] = [];
  const excluded: { transactionId: string; reason: string }[] = [];
  const supplierById = new Map(ref.suppliers.map((s) => [s.id, s]));
  const siteById = new Map(ref.sites.map((s) => [s.id, s]));
  const accountById = new Map(ref.accounts.map((a) => [a.id, a]));
  const inScope = (supplierId: string, siteId: string) =>
    (!input.scope?.supplierIds?.length || input.scope.supplierIds.includes(supplierId)) &&
    (!input.scope?.siteIds?.length || input.scope.siteIds.includes(siteId));

  /* ---------------- 1. transactions: dedupe + resolve ---------------- */
  const txnById = new Map<string, FuelTransaction>();
  const dupRows = new Map<string, FuelTransaction[]>();
  for (const t of input.transactions) {
    if (txnById.has(t.id)) (dupRows.get(t.id) ?? dupRows.set(t.id, []).get(t.id)!).push(t);
    else txnById.set(t.id, t);
  }
  const resolution = new Map<string, TransactionResolution>();
  for (const t of txnById.values()) resolution.set(t.id, resolveTransaction(t, ref));

  const scopedTxnIds: string[] = []; // in period and in scope (or unmapped): must all be accounted for
  const grouped: { t: FuelTransaction; r: Extract<TransactionResolution, { kind: "MAPPED" }> }[] = [];
  for (const t of txnById.values()) {
    if (!inPeriod(t.businessDate, period)) continue;
    const r = resolution.get(t.id)!;
    if (r.kind === "MAPPED") {
      if (!inScope(r.supplierId, r.siteId)) continue;
      scopedTxnIds.push(t.id);
      grouped.push({ t, r });
    } else if (r.kind === "EXCLUDED") {
      // Exclusion rules carry no site, so excluded rows are only listed when no site scope is set.
      if (input.scope?.siteIds?.length || input.scope?.supplierIds?.length) continue;
      scopedTxnIds.push(t.id);
      excluded.push({ transactionId: t.id, reason: r.reason });
    } else {
      scopedTxnIds.push(t.id);
      exceptions.push({
        code: "UNMAPPED_TRANSACTION",
        severity: "ERROR",
        message: `${t.profileCode} transaction ${t.externalId} (${t.businessDate}, ${t.litres.toFixed(2)} L): ${r.reason}`,
        transactionIds: [t.id],
        holdsRecords: true,
      });
    }
    const dups = dupRows.get(t.id);
    if (dups) {
      exceptions.push({
        code: "DUPLICATE_TRANSACTION",
        severity: "ERROR",
        message: `Transaction ${t.externalId} supplied ${dups.length + 1} times (${[t, ...dups].map((d) => `${d.sourceFile}:${d.sourceRow}`).join(", ")}); counted once`,
        transactionIds: [t.id],
        holdsRecords: false,
      });
    }
  }

  // Row-level checks on everything accounted for in this batch.
  for (const id of scopedTxnIds) {
    const t = txnById.get(id)!;
    const computed = round(t.litres.times(t.unitPrice), 2, settings.roundingMode);
    if (!withinTolerance(computed, t.amount, settings.rowAmountTolerance)) {
      exceptions.push({
        code: "ROW_AMOUNT_MISMATCH",
        severity: "WARNING",
        message: `Transaction ${t.externalId}: ${t.litres.toFixed()} L x R${t.unitPrice.toFixed()} = R${computed.toFixed(2)} but the export shows R${t.amount.toFixed(2)}`,
        transactionIds: [t.id],
        holdsRecords: false,
      });
    }
    if (!t.litres.isPositive()) {
      exceptions.push({
        code: "REVERSAL",
        severity: "INFO",
        message: `Transaction ${t.externalId} has ${t.litres.toFixed(2)} L (reversal or zero-volume row); included with its sign`,
        transactionIds: [t.id],
        holdsRecords: false,
      });
    }
  }

  /* ---------------- 2. invoices: resolve, dedupe, check ---------------- */
  const invResolution = new Map<string, InvoiceResolution>();
  for (const inv of input.invoices) invResolution.set(inv.id, resolveInvoice(inv, ref));

  const invoiceKey = (inv: Invoice) => {
    const r = invResolution.get(inv.id)!;
    return `${r.supplierId ?? `${inv.supplierName}|${inv.supplierVatNumber ?? ""}`}|${inv.number}`;
  };
  const byNumber = new Map<string, Invoice[]>();
  for (const inv of input.invoices) {
    const k = invoiceKey(inv);
    (byNumber.get(k) ?? byNumber.set(k, []).get(k)!).push(inv);
  }
  const fingerprint = (inv: Invoice) =>
    JSON.stringify([
      inv.date,
      inv.customerName,
      fixed(inv.grandTotal),
      inv.lines.map((l) => [fixed(l.quantity), fixed(l.unitPrice), fixed(l.exclTotal)]),
    ]);

  const primaries: Invoice[] = [];
  const scopedLineIds: string[] = [];
  const invoiceInScope = (inv: Invoice) => {
    if (!inPeriod(inv.date, period)) return false;
    const r = invResolution.get(inv.id)!;
    if (r.ok) return inScope(r.supplierId, r.siteId);
    return true; // unresolved invoices are always shown
  };

  const describeVersion = (inv: Invoice) =>
    `${inv.sourceFile} p${inv.sourcePages.join(",")}${inv.isCopy ? " (copy)" : ""}: ${inv.lines
      .map((l) => `${l.quantity.toFixed(2)} L @ R${l.unitPrice.toFixed()}`)
      .join(" + ")}, total R${inv.grandTotal.toFixed(inv.amountDecimals)}`;

  for (const group of byNumber.values()) {
    const versions = new Set(group.map(fingerprint));
    if (versions.size > 1) {
      // The same invoice number with different contents (e.g. a supplier re-issue).
      // Counting either version could be wrong, so NONE is counted until a user
      // marks the superseded version; this blocks approval.
      const inScopeVersions = group.filter(invoiceInScope);
      if (inScopeVersions.length === 0) continue;
      const lineIds = inScopeVersions.flatMap((inv) => inv.lines.map((l) => l.id));
      scopedLineIds.push(...lineIds);
      exceptions.push({
        code: "DUPLICATE_INVOICE_CONFLICT",
        severity: "ERROR",
        message: `Invoice ${group[0]!.number} exists in ${versions.size} different versions; none is counted until the superseded version is marked. Versions: ${inScopeVersions.map(describeVersion).join(" | ")}`,
        invoiceId: inScopeVersions[0]!.id,
        invoiceLineIds: lineIds,
        holdsRecords: true,
      });
      continue;
    }
    const ordered = [...group].sort((a, b) => Number(a.isCopy) - Number(b.isCopy));
    const primary = ordered[0]!;
    if (invoiceInScope(primary)) {
      primaries.push(primary);
      if (primary.isCopy) {
        exceptions.push({
          code: "INVOICE_COPY_ONLY",
          severity: "INFO",
          message: `Invoice ${primary.number} was supplied only as a reprinted copy ("${primary.documentTitle}")`,
          invoiceId: primary.id,
          holdsRecords: false,
        });
      }
    }
    for (const dup of ordered.slice(1)) {
      if (!invoiceInScope(dup)) continue;
      for (const l of dup.lines) scopedLineIds.push(l.id);
      exceptions.push({
        code: "DUPLICATE_INVOICE",
        severity: "WARNING",
        message: `Invoice ${dup.number} supplied more than once with identical contents (${dup.sourceFile} p${dup.sourcePages.join(",")}${dup.isCopy ? ", copy" : ""}); counted once from ${primary.sourceFile} p${primary.sourcePages.join(",")}`,
        invoiceId: dup.id,
        invoiceLineIds: dup.lines.map((l) => l.id),
        holdsRecords: true,
      });
    }
  }

  const lineRefs: { ref: LineRef; r: Extract<InvoiceResolution, { ok: true }> }[] = [];
  for (const inv of primaries) {
    for (const l of inv.lines) scopedLineIds.push(l.id);
    const r = invResolution.get(inv.id)!;
    for (const issue of checkInvoiceArithmetic(inv, settings.roundingMode)) {
      exceptions.push({ code: "INVOICE_ARITHMETIC", severity: "ERROR", message: `Invoice ${inv.number}: ${issue.message}`, invoiceId: inv.id, holdsRecords: false });
    }
    if (inv.crossCheckStatus && inv.crossCheckStatus !== "AGREED" && inv.crossCheckStatus !== "SKIPPED") {
      const what = inv.crossCheckStatus === "DISAGREED" ? "disagrees with the stored figures" : inv.crossCheckStatus === "FAILED" ? "could not be completed" : "has not finished yet";
      exceptions.push({
        code: "INVOICE_NOT_CROSS_CHECKED",
        severity: "WARNING",
        message: `Invoice ${inv.number}: the independent AI read of the PDF ${what}; the invoice was confirmed by a person`,
        invoiceId: inv.id,
        holdsRecords: false,
      });
    }
    if (!r.ok) {
      exceptions.push({
        code: "INVOICE_UNRESOLVED",
        severity: "ERROR",
        message: `Invoice ${inv.number} (${inv.date}): ${r.errors.join("; ")}`,
        invoiceId: inv.id,
        invoiceLineIds: inv.lines.map((l) => l.id),
        holdsRecords: true,
      });
      continue;
    }
    if (r.referenceDate && r.referenceDate !== inv.date) {
      exceptions.push({
        code: "INVOICE_DATE_MISMATCH",
        severity: "WARNING",
        message: `Invoice ${inv.number}: reference "${inv.reference}" names ${r.referenceDate} but the invoice date is ${inv.date}; the invoice date is used`,
        invoiceId: inv.id,
        holdsRecords: false,
      });
    }
    for (const line of inv.lines) lineRefs.push({ ref: { invoice: inv, line }, r });
  }

  /* ---------------- 3. group + pair ---------------- */
  interface Bucket {
    supplierId: string;
    siteId: string;
    accountId: string;
    date: IsoDate;
    txnsByPrice: Map<string, FuelTransaction[]>;
    lines: LineRef[];
  }
  const buckets = new Map<string, Bucket>();
  const bucketFor = (supplierId: string, siteId: string, accountId: string, date: IsoDate) => {
    const k = `${date}|${supplierId}|${siteId}|${accountId}`;
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = { supplierId, siteId, accountId, date, txnsByPrice: new Map(), lines: [] }));
    return b;
  };
  for (const { t, r } of grouped) {
    const b = bucketFor(r.supplierId, r.siteId, r.accountId, t.businessDate);
    const p = fixed(t.unitPrice);
    (b.txnsByPrice.get(p) ?? b.txnsByPrice.set(p, []).get(p)!).push(t);
  }
  for (const { ref: lr, r } of lineRefs) bucketFor(r.supplierId, r.siteId, r.accountId, lr.invoice.date).lines.push(lr);

  const supplierDecimals = new Map<string, number>();
  for (const { ref: lr, r } of lineRefs) if (!supplierDecimals.has(r.supplierId)) supplierDecimals.set(r.supplierId, lr.invoice.amountDecimals);

  const contractPriceFor = (siteId: string, accountId: string, date: IsoDate): Decimal | null => {
    const hits = ref.contractPrices
      .filter((c) => c.siteId === siteId && c.accountId === accountId && c.effectiveFrom <= date && (c.effectiveTo === null || c.effectiveTo >= date))
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    return hits[0]?.price ?? null;
  };

  const transactionCategories: Record<string, string> = {};
  for (const { t } of grouped) transactionCategories[t.id] = categorize(t, ref).categoryId;

  // Every transaction must be placed by an explicit rule; there is no silent default.
  // One error per distinct fleet group + vehicle, so a new vehicle shows up once, not once per fill.
  const uncategorised = new Map<string, FuelTransaction[]>();
  for (const { t } of grouped) {
    if (transactionCategories[t.id] !== UNCATEGORISED) continue;
    const key = `${norm(t.fleetGroup ?? "")}\u0000${norm(t.vehicle)}`;
    uncategorised.set(key, [...(uncategorised.get(key) ?? []), t]);
  }
  for (const txns of uncategorised.values()) {
    const t = txns[0]!;
    exceptions.push({
      code: "UNCATEGORISED_TRANSACTION",
      severity: "ERROR",
      message:
        `No fuel category rule matches fleet group "${t.fleetGroup ?? ""}", vehicle "${t.vehicle}" ` +
        `(${txns.length} transaction${txns.length === 1 ? "" : "s"}, ${sum(txns.map((x) => x.litres)).toFixed(2)} L). ` +
        `Add a category rule under Reference data > Fuel split, then re-run the batch.`,
      transactionIds: txns.map((x) => x.id),
      holdsRecords: false,
    });
  }

  const categoryIds = ref.categories.map((c) => c.id);
  for (const id of new Set(Object.values(transactionCategories))) if (!categoryIds.includes(id)) categoryIds.push(id);

  const splitFor = (txns: FuelTransaction[], expected: Decimal | null, dp: number): CategorySplit[] => {
    if (txns.length === 0) return [];
    const rows = categoryIds
      .map((categoryId) => {
        const mine = txns.filter((t) => transactionCategories[t.id] === categoryId);
        return { categoryId, transactionCount: mine.length, litres: sum(mine.map((t) => t.litres)), amount: ZERO };
      })
      .filter((r) => r.transactionCount > 0);
    if (expected) {
      const parts = allocate(expected, rows.map((r) => r.litres), dp);
      rows.forEach((r, i) => (r.amount = parts[i]!));
    }
    return rows;
  };

  const matches: MatchResult[] = [];
  const usedKeys = new Set<string>();
  const uniqueKey = (base: string) => {
    let k = base;
    for (let n = 2; usedKeys.has(k); n++) k = `${base}#${n}`;
    usedKeys.add(k);
    return k;
  };

  for (const b of [...buckets.values()].sort((x, y) => `${x.date}|${x.supplierId}|${x.siteId}|${x.accountId}`.localeCompare(`${y.date}|${y.supplierId}|${y.siteId}|${y.accountId}`))) {
    const prices = [...b.txnsByPrice.keys()].sort();
    const lines = [...b.lines].sort((x, y) => x.invoice.number.localeCompare(y.invoice.number) || x.line.lineNo - y.line.lineNo);
    const pairs: { price: string | null; line: LineRef | null }[] = [];
    const freePrices = new Set(prices);
    const leftoverLines: LineRef[] = [];
    for (const lr of lines) {
      const p = fixed(lr.line.unitPrice);
      if (freePrices.has(p)) {
        freePrices.delete(p);
        pairs.push({ price: p, line: lr });
      } else leftoverLines.push(lr);
    }
    if (leftoverLines.length === 1 && freePrices.size === 1) {
      pairs.push({ price: [...freePrices][0]!, line: leftoverLines[0]! });
      freePrices.clear();
      leftoverLines.length = 0;
    }
    for (const p of freePrices) pairs.push({ price: p, line: null });
    for (const lr of leftoverLines) pairs.push({ price: null, line: lr });

    const contract = contractPriceFor(b.siteId, b.accountId, b.date);
    const supplier = supplierById.get(b.supplierId)!;

    for (const { price, line: lr } of pairs) {
      const txns = price ? [...b.txnsByPrice.get(price)!].sort((x, y) => x.timestamp.localeCompare(y.timestamp) || x.id.localeCompare(y.id)) : [];
      const litres = sum(txns.map((t) => t.litres));
      const txnPrice = price ? new Decimal(price) : null;
      const dp = supplier.amountDecimals ?? lr?.invoice.amountDecimals ?? supplierDecimals.get(b.supplierId) ?? 2;
      const discount = lr?.line.discountPercent ?? ZERO;
      const expected = txnPrice ? round(litres.times(txnPrice).times(new Decimal(1).minus(discount.div(HUNDRED))), dp, settings.roundingMode) : null;
      const key = uniqueKey(`${b.date}|${b.supplierId}|${b.siteId}|${b.accountId}|${price ?? fixed(lr!.line.unitPrice)}`);

      const issues: MatchIssue[] = [];
      let status: MatchStatus;
      if (lr && txnPrice) {
        if (!lr.line.unitPrice.eq(txnPrice)) issues.push("PRICE");
        if (contract && !lr.line.unitPrice.eq(contract) && settings.contractPriceMismatch === "ERROR") issues.push("CONTRACT_PRICE");
        if (!withinTolerance(lr.line.quantity, litres, settings.litreTolerance)) issues.push("QTY");
        if (!withinTolerance(lr.line.exclTotal, expected!, settings.amountTolerance)) issues.push("AMOUNT");
        status = issues.includes("PRICE") || issues.includes("CONTRACT_PRICE") ? "PRICE_VARIANCE" : issues.includes("QTY") ? "QTY_VARIANCE" : issues.includes("AMOUNT") ? "AMOUNT_VARIANCE" : "MATCHED";
      } else if (txnPrice) {
        status = "UNINVOICED";
      } else {
        status = "NO_TRANSACTIONS";
      }

      const billedPrice = lr?.line.unitPrice ?? txnPrice!;
      if (contract && !billedPrice.eq(contract) && !issues.includes("CONTRACT_PRICE")) {
        exceptions.push({
          code: "CONTRACT_PRICE_MISMATCH",
          severity: "WARNING",
          message: `${siteById.get(b.siteId)!.name} ${accountById.get(b.accountId)!.code} ${b.date}: ${lr ? "invoiced" : "transaction"} price R${billedPrice.toFixed()} differs from contract price R${contract.toFixed()}`,
          matchKey: key,
          holdsRecords: false,
        });
      } else if (!contract) {
        exceptions.push({
          code: "NO_CONTRACT_PRICE",
          severity: "INFO",
          message: `${siteById.get(b.siteId)!.name} ${accountById.get(b.accountId)!.code} ${b.date}: no contract price configured`,
          matchKey: key,
          holdsRecords: false,
        });
      }

      matches.push({
        key,
        businessDate: b.date,
        supplierId: b.supplierId,
        siteId: b.siteId,
        accountId: b.accountId,
        status,
        issues,
        transactionIds: txns.map((t) => t.id),
        transactionCount: txns.length,
        transactionLitres: litres,
        transactionUnitPrice: txnPrice,
        transactionAmountSum: sum(txns.map((t) => t.amount)),
        expectedAmount: expected,
        amountDecimals: dp,
        invoiceId: lr?.invoice.id ?? null,
        invoiceNumber: lr?.invoice.number ?? null,
        invoiceLineId: lr?.line.id ?? null,
        invoiceQuantity: lr?.line.quantity ?? null,
        invoiceUnitPrice: lr?.line.unitPrice ?? null,
        invoiceDiscountPercent: lr?.line.discountPercent ?? null,
        invoiceExclTotal: lr?.line.exclTotal ?? null,
        invoiceInclTotal: lr?.line.inclTotal ?? null,
        contractPrice: contract,
        litreVariance: lr && txnPrice ? lr.line.quantity.minus(litres) : null,
        amountVariance: lr && expected ? lr.line.exclTotal.minus(expected) : null,
        categorySplit: splitFor(txns, expected, dp),
        diagnostics: [],
      });
    }
  }

  /* ---------------- 4. diagnostics ---------------- */
  addDiagnostics(matches, txnById, resolution, scopedTxnIds, settings);

  /* ---------------- 5. totals + integrity ---------------- */
  const totals = computeTotals(matches, scopedTxnIds.length, excluded.length, exceptions, primaries.length, scopedLineIds.length, categoryIds);
  const integrity = checkIntegrity({ matches, exceptions, excluded, scopedTxnIds, scopedLineIds, txnById, totals, period, transactionCategories, categoryIds });

  exceptions.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.code.localeCompare(b.code) ||
      a.message.localeCompare(b.message),
  );
  return { period, matches, transactionCategories, exceptions, excluded, totals, integrity };
}

/* ------------------------------------------------------------------ */

function addDiagnostics(
  matches: MatchResult[],
  txnById: Map<string, FuelTransaction>,
  resolution: Map<string, TransactionResolution>,
  scopedTxnIds: string[],
  settings: ValidationSettings,
) {
  const mapped = [...txnById.values()].filter((t) => resolution.get(t.id)!.kind === "MAPPED");
  const resOf = (t: FuelTransaction) => resolution.get(t.id) as Extract<TransactionResolution, { kind: "MAPPED" }>;
  const unmappedInBatch = scopedTxnIds.map((id) => txnById.get(id)!).filter((t) => resolution.get(t.id)!.kind === "UNMAPPED");
  const describe = (t: FuelTransaction) => `${t.externalId} (${t.businessDate}, ${t.registration || t.vehicle}, ${t.litres.toFixed(2)} L)`;

  for (const m of matches) {
    const needs = m.issues.includes("QTY") || m.status === "UNINVOICED" || m.status === "NO_TRANSACTIONS";
    if (!needs) continue;

    // a) Would the alternative date field explain it?
    if (m.invoiceQuantity && m.invoiceUnitPrice) {
      const alt = mapped.filter((t) => {
        const r = resOf(t);
        return t.altBusinessDate === m.businessDate && r.supplierId === m.supplierId && r.siteId === m.siteId && r.accountId === m.accountId && t.unitPrice.eq(m.invoiceUnitPrice!);
      });
      if (alt.length && mapped.some((t) => t.altBusinessDate !== null)) {
        const altLitres = sum(alt.map((t) => t.litres));
        if (withinTolerance(altLitres, m.invoiceQuantity, settings.litreTolerance) && !altLitres.eq(m.transactionLitres)) {
          m.diagnostics.push({
            code: "ALT_DATE_MATCH",
            message: `The invoice quantity ${m.invoiceQuantity.toFixed(2)} L matches exactly when transactions are dated by the export's alternative date field (e.g. "Created At"). Check the date setting for this export profile.`,
            transactionIds: alt.map((t) => t.id),
          });
        }
      }
    }

    // b) Subset search for the litre difference.
    const invoiceQty = m.invoiceQuantity ?? ZERO;
    const delta = invoiceQty.minus(m.transactionLitres);
    if (delta.isZero()) continue;
    if (delta.isPositive() && m.invoiceUnitPrice) {
      const inThis = new Set(m.transactionIds);
      const candidates = [
        ...mapped.filter((t) => {
          const r = resOf(t);
          return !inThis.has(t.id) && r.supplierId === m.supplierId && r.siteId === m.siteId && Math.abs(dayDiff(t.businessDate, m.businessDate)) <= settings.diagnosticDays && t.unitPrice.eq(m.invoiceUnitPrice!);
        }),
        ...unmappedInBatch.filter((t) => Math.abs(dayDiff(t.businessDate, m.businessDate)) <= settings.diagnosticDays && t.unitPrice.eq(m.invoiceUnitPrice!)),
      ];
      const res = findSubsets(candidates.map((t) => ({ id: t.id, litres: t.litres })), delta, settings.litreTolerance, settings.diagnosticMaxCombination);
      for (const sol of res.solutions) {
        m.diagnostics.push({
          code: "EXTRA_TRANSACTIONS_EXPLAIN",
          message: `The invoice is ${delta.toFixed(2)} L higher than the transactions. These transactions from another day/account/unmapped add up to exactly that: ${sol.map((id) => describe(txnById.get(id)!)).join("; ")}`,
          transactionIds: sol,
        });
      }
      if (res.truncated) m.diagnostics.push({ code: "SEARCH_TRUNCATED", message: "Too many candidate transactions to search every combination" });
    } else if (delta.isNegative() && m.transactionIds.length && m.invoiceId) {
      // (For uninvoiced groups the "subset" would be the whole group, which explains nothing.)
      const res = findSubsets(
        m.transactionIds.map((id) => ({ id, litres: txnById.get(id)!.litres })),
        delta.negated(),
        settings.litreTolerance,
        settings.diagnosticMaxCombination,
      );
      for (const sol of res.solutions) {
        m.diagnostics.push({
          code: "MISSING_TRANSACTIONS_EXPLAIN",
          message: `The invoice is ${delta.negated().toFixed(2)} L lower than the transactions. These transactions add up to exactly that difference and may not have been billed (or were billed on another day): ${sol.map((id) => describe(txnById.get(id)!)).join("; ")}`,
          transactionIds: sol,
        });
      }
      if (res.truncated) m.diagnostics.push({ code: "SEARCH_TRUNCATED", message: "Too many transactions in this group to search every combination" });
    }
  }

  // c) Litres not billed in one group but over-billed in a neighbouring group of the same site.
  for (const u of matches.filter((x) => x.status === "UNINVOICED")) {
    for (const m of matches) {
      if (m === u || !m.litreVariance || !m.litreVariance.isPositive()) continue;
      if (m.supplierId !== u.supplierId || m.siteId !== u.siteId || Math.abs(dayDiff(m.businessDate, u.businessDate)) > settings.diagnosticDays) continue;
      if (withinTolerance(m.litreVariance, u.transactionLitres, settings.litreTolerance)) {
        const msg = `${u.transactionLitres.toFixed(2)} L un-invoiced in group ${u.key} equals the over-billed quantity on invoice ${m.invoiceNumber} (group ${m.key}); probably billed under the other account/day.`;
        u.diagnostics.push({ code: "BILLED_UNDER_OTHER_GROUP", message: msg, relatedMatchKeys: [m.key] });
        m.diagnostics.push({ code: "BILLED_UNDER_OTHER_GROUP", message: msg, relatedMatchKeys: [u.key] });
      }
    }
  }

  // d) Several invoice lines for one group that only add up together.
  const byGroup = new Map<string, MatchResult[]>();
  for (const m of matches) {
    const g = `${m.businessDate}|${m.supplierId}|${m.siteId}|${m.accountId}`;
    (byGroup.get(g) ?? byGroup.set(g, []).get(g)!).push(m);
  }
  for (const group of byGroup.values()) {
    const withInvoice = group.filter((m) => m.invoiceQuantity);
    if (withInvoice.length < 2) continue;
    const invoiced = sum(withInvoice.map((m) => m.invoiceQuantity!));
    const litres = sum(group.map((m) => m.transactionLitres));
    if (withinTolerance(invoiced, litres, settings.litreTolerance) && group.some((m) => m.status !== "MATCHED")) {
      const nums = [...new Set(withInvoice.map((m) => m.invoiceNumber))].join(", ");
      for (const m of group) {
        m.diagnostics.push({
          code: "LINES_COMBINED_MATCH",
          message: `Invoices/lines ${nums} together equal the ${litres.toFixed(2)} L of transactions for this site, account and day (split or duplicate billing?).`,
          relatedMatchKeys: group.filter((x) => x !== m).map((x) => x.key),
        });
      }
    }
  }
}

function computeTotals(
  matches: MatchResult[],
  transactionsInScope: number,
  excludedCount: number,
  exceptions: BatchException[],
  invoicesInScope: number,
  invoiceLinesInScope: number,
  categoryIds: string[],
): BatchTotals {
  const withInvoice = matches.filter((m) => m.invoiceLineId);
  const withTxns = matches.filter((m) => m.transactionCount > 0);
  const transactionLitres = sum(matches.map((m) => m.transactionLitres));
  const invoicedQuantity = sum(withInvoice.map((m) => m.invoiceQuantity!));
  const expectedAmount = sum(withTxns.map((m) => m.expectedAmount!));
  const invoicedExclTotal = sum(withInvoice.map((m) => m.invoiceExclTotal!));
  return {
    transactionsInScope,
    transactionsMatchedToGroups: matches.reduce((n, m) => n + m.transactionCount, 0),
    transactionsExcluded: excludedCount,
    transactionsUnmapped: exceptions.filter((e) => e.code === "UNMAPPED_TRANSACTION").length,
    transactionLitres,
    transactionAmountSum: sum(matches.map((m) => m.transactionAmountSum)),
    expectedAmount,
    invoicesInScope,
    invoiceLinesInScope,
    invoicedQuantity,
    invoicedExclTotal,
    invoicedInclTotal: sum(withInvoice.map((m) => m.invoiceInclTotal!)),
    matched: matches.filter((m) => m.status === "MATCHED").length,
    variances: matches.filter((m) => m.status.endsWith("_VARIANCE")).length,
    uninvoiced: matches.filter((m) => m.status === "UNINVOICED").length,
    noTransactions: matches.filter((m) => m.status === "NO_TRANSACTIONS").length,
    netLitreVariance: invoicedQuantity.minus(transactionLitres),
    netAmountVariance: invoicedExclTotal.minus(expectedAmount),
    categorySplit: categoryIds.map((categoryId) => {
      const rows = matches.flatMap((m) => m.categorySplit.filter((s) => s.categoryId === categoryId));
      return {
        categoryId,
        transactionCount: rows.reduce((n, r) => n + r.transactionCount, 0),
        litres: sum(rows.map((r) => r.litres)),
        amount: sum(rows.map((r) => r.amount)),
      };
    }),
  };
}

/**
 * Prove the result is complete and internally consistent. Any failure blocks
 * approval/export of the batch.
 */
export function checkIntegrity(args: {
  matches: MatchResult[];
  exceptions: BatchException[];
  excluded: { transactionId: string; reason: string }[];
  scopedTxnIds: string[];
  scopedLineIds: string[];
  txnById: Map<string, FuelTransaction>;
  totals: BatchTotals;
  period: { from: IsoDate; to: IsoDate };
  transactionCategories: Record<string, string>;
  categoryIds: string[];
}): { ok: boolean; failures: string[] } {
  const failures: string[] = [];
  const { matches, exceptions, excluded, scopedTxnIds, scopedLineIds, txnById, totals, period, transactionCategories, categoryIds } = args;

  // Every in-scope transaction is in exactly one bucket.
  const txnCount = new Map<string, number>(scopedTxnIds.map((id) => [id, 0]));
  const bump = (id: string, where: string) => {
    if (!txnCount.has(id)) failures.push(`Transaction ${id} appears in ${where} but is not in scope`);
    else txnCount.set(id, txnCount.get(id)! + 1);
  };
  for (const m of matches) for (const id of m.transactionIds) bump(id, `match ${m.key}`);
  for (const e of excluded) bump(e.transactionId, "the excluded list");
  for (const e of exceptions) if (e.holdsRecords) for (const id of e.transactionIds ?? []) bump(id, `exception ${e.code}`);
  for (const [id, n] of txnCount) if (n !== 1) failures.push(`Transaction ${id} is accounted for ${n} times (expected exactly once)`);

  // Every in-scope invoice line is in exactly one bucket.
  const lineCount = new Map<string, number>(scopedLineIds.map((id) => [id, 0]));
  const bumpLine = (id: string, where: string) => {
    if (!lineCount.has(id)) failures.push(`Invoice line ${id} appears in ${where} but is not in scope`);
    else lineCount.set(id, lineCount.get(id)! + 1);
  };
  for (const m of matches) if (m.invoiceLineId) bumpLine(m.invoiceLineId, `match ${m.key}`);
  for (const e of exceptions) if (e.holdsRecords) for (const id of e.invoiceLineIds ?? []) bumpLine(id, `exception ${e.code}`);
  for (const [id, n] of lineCount) if (n !== 1) failures.push(`Invoice line ${id} is accounted for ${n} times (expected exactly once)`);

  // Each match's figures recompute from its records.
  for (const m of matches) {
    const txns = m.transactionIds.map((id) => txnById.get(id));
    if (txns.some((t) => !t)) {
      failures.push(`Match ${m.key} references an unknown transaction`);
      continue;
    }
    if (m.transactionCount !== txns.length) failures.push(`Match ${m.key}: transaction count mismatch`);
    if (!sum(txns.map((t) => t!.litres)).eq(m.transactionLitres)) failures.push(`Match ${m.key}: litres do not recompute`);
    if (!sum(txns.map((t) => t!.amount)).eq(m.transactionAmountSum)) failures.push(`Match ${m.key}: amount sum does not recompute`);
    if (txns.some((t) => t!.businessDate !== m.businessDate)) failures.push(`Match ${m.key}: contains a transaction from another day`);
    if (m.businessDate < period.from || m.businessDate > period.to) failures.push(`Match ${m.key}: outside the batch period`);
    if (m.invoiceQuantity && m.transactionUnitPrice && !m.litreVariance!.eq(m.invoiceQuantity.minus(m.transactionLitres))) {
      failures.push(`Match ${m.key}: litre variance does not recompute`);
    }
    // Fuel split: every transaction in exactly one category; parts add up to the whole.
    if (m.categorySplit.reduce((n, s) => n + s.transactionCount, 0) !== m.transactionCount) failures.push(`Match ${m.key}: fuel split transaction count does not add up`);
    if (!sum(m.categorySplit.map((s) => s.litres)).eq(m.transactionLitres)) failures.push(`Match ${m.key}: fuel split litres do not add up`);
    if (m.expectedAmount && !sum(m.categorySplit.map((s) => s.amount)).eq(m.expectedAmount)) failures.push(`Match ${m.key}: fuel split amounts do not add up to the expected amount`);
    for (const s of m.categorySplit) {
      const litres = sum(txns.filter((t) => transactionCategories[t!.id] === s.categoryId).map((t) => t!.litres));
      if (!litres.eq(s.litres)) failures.push(`Match ${m.key}: ${s.categoryId} litres do not recompute`);
    }
  }

  // Totals equal the sum of the detail rows.
  const t2 = computeTotals(
    matches,
    totals.transactionsInScope,
    totals.transactionsExcluded,
    exceptions,
    totals.invoicesInScope,
    totals.invoiceLinesInScope,
    categoryIds,
  );
  for (const k of Object.keys(totals) as (keyof BatchTotals)[]) {
    if (k === "categorySplit") continue;
    const a = totals[k];
    const b = t2[k];
    const equal = a instanceof Decimal && b instanceof Decimal ? a.eq(b) : a === b;
    if (!equal) failures.push(`Total "${k}" does not equal the sum of the detail rows`);
  }
  const splitEqual =
    totals.categorySplit.length === t2.categorySplit.length &&
    totals.categorySplit.every((s, i) => {
      const o = t2.categorySplit[i]!;
      return s.categoryId === o.categoryId && s.transactionCount === o.transactionCount && s.litres.eq(o.litres) && s.amount.eq(o.amount);
    });
  if (!splitEqual) failures.push(`Total "categorySplit" does not equal the sum of the detail rows`);
  if (!sum(totals.categorySplit.map((s) => s.litres)).eq(totals.transactionLitres)) failures.push("Fuel split litres do not add up to the total litres");
  if (!sum(totals.categorySplit.map((s) => s.amount)).eq(totals.expectedAmount)) failures.push("Fuel split amounts do not add up to the total expected amount");
  if (totals.transactionsMatchedToGroups + totals.transactionsExcluded + totals.transactionsUnmapped !== totals.transactionsInScope) {
    failures.push("Grouped + excluded + unmapped transactions do not add up to the transactions in scope");
  }
  return { ok: failures.length === 0, failures };
}
