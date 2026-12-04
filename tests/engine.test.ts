import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/money";
import { checkIntegrity, reconcile, type ReconcileInput } from "@/lib/reconcile/engine";
import { findSubsets } from "@/lib/reconcile/diagnostics";
import { splitReference } from "@/lib/reconcile/resolve";
import { allocate, categorize, UNCATEGORISED } from "@/lib/reconcile/categorize";
import { DEFAULT_SETTINGS, SEED_REFERENCE } from "@/lib/reference/seed";
import type { FuelTransaction, Invoice } from "@/lib/domain/types";

const D = (s: string) => new Decimal(s);
let seq = 0;

type TxnSpec = Partial<Pick<FuelTransaction, "externalId" | "profileCode" | "altBusinessDate" | "depot" | "fleetGroup">> & {
  litres: string;
  price?: string;
  date?: string;
  amount?: string;
};

function txn(p: TxnSpec): FuelTransaction {
  const id = p.externalId ?? `T${++seq}`;
  const price = D(p.price ?? "30.72");
  const litres = D(p.litres);
  return {
    id: `FMS:${id}`,
    profileCode: p.profileCode ?? "FMS",
    sourceFile: "test.csv",
    sourceRow: seq,
    externalId: id,
    businessDate: p.date ?? "2026-11-26",
    timestamp: `${p.date ?? "2026-11-26"}T10:00:00`,
    altBusinessDate: p.altBusinessDate ?? null,
    depot: p.depot ?? "JBM Kuruman",
    fleetGroup: p.fleetGroup === undefined ? "COMBINED" : p.fleetGroup,
    registration: "REG",
    vehicle: "V",
    litres,
    unitPrice: price,
    amount: p.amount ? D(p.amount) : litres.times(price).toDecimalPlaces(2),
    type: null,
  };
}

function invoice(p: { number?: string; qty: string; price?: string; date?: string; customer?: string; reference?: string; dp?: number; excl?: string }): Invoice {
  const number = p.number ?? `INV${++seq}`;
  const qty = D(p.qty);
  const price = D(p.price ?? "30.72");
  const dp = p.dp ?? 4;
  const excl = p.excl ? D(p.excl) : qty.times(price).toDecimalPlaces(dp);
  const date = p.date ?? "2026-11-26";
  const [y, m, d] = date.split("-");
  return {
    id: `f.pdf#${number}`,
    number,
    documentTitle: "TAX INVOICE",
    isCopy: false,
    date,
    dueDate: date,
    reference: p.reference ?? `KURUMAN - ${d}/${m}/${y}`,
    supplierName: "JBM FUELS",
    supplierVatNumber: "4910313404",
    customerName: p.customer ?? "AUTOFORCE COMBINED",
    customerVatNumber: null,
    totalDiscount: D("0"),
    totalExclusive: excl,
    totalVat: D("0"),
    grandTotal: excl,
    amountDecimals: dp,
    lines: [
      { id: `f.pdf#${number}:1`, lineNo: 1, description: "KURUMAN DEPOT DIESEL", quantity: qty, unitPrice: price, discountPercent: D("0"), vatPercent: D("0"), exclTotal: excl, inclTotal: excl },
    ],
    sourceFile: "f.pdf",
    sourcePages: [1],
    extractionMethod: "TEXT",
  };
}

const base = (over: Partial<ReconcileInput>): ReconcileInput => ({
  period: { from: "2026-11-26", to: "2026-11-26" },
  transactions: [],
  invoices: [],
  reference: SEED_REFERENCE,
  settings: DEFAULT_SETTINGS,
  ...over,
});

describe("reconciliation engine", () => {
  it("matches exactly and rounds the expected amount at the invoice's precision", () => {
    // 100.33 + 50.01 = 150.34 L x 30.72 = 4618.4448
    const r = reconcile(base({ transactions: [txn({ litres: "100.33" }), txn({ litres: "50.01" })], invoices: [invoice({ qty: "150.34" })] }));
    expect(r.matches[0]!.status).toBe("MATCHED");
    expect(r.matches[0]!.expectedAmount!.toFixed(4)).toBe("4618.4448");
    expect(r.integrity.ok).toBe(true);
  });

  it("flags a 0.01 L difference with zero tolerance, and accepts it when tolerance allows", () => {
    const input = base({ transactions: [txn({ litres: "100.00" })], invoices: [invoice({ qty: "100.01" })] });
    const strict = reconcile(input);
    expect(strict.matches[0]!.status).toBe("QTY_VARIANCE");
    expect(strict.matches[0]!.litreVariance!.toFixed(2)).toBe("0.01");
    const lenient = reconcile({ ...input, settings: { ...DEFAULT_SETTINGS, litreTolerance: D("0.01"), amountTolerance: D("0.31") } });
    expect(lenient.matches[0]!.status).toBe("MATCHED");
  });

  it("reports a price variance when the invoice price differs from the pump price", () => {
    const r = reconcile(base({ transactions: [txn({ litres: "100" })], invoices: [invoice({ qty: "100", price: "30.99" })] }));
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]!.status).toBe("PRICE_VARIANCE");
    expect(r.matches[0]!.issues).toContain("PRICE");
    expect(r.exceptions.some((e) => e.code === "CONTRACT_PRICE_MISMATCH")).toBe(true);
  });

  it("treats contract price mismatch as a status when configured as ERROR", () => {
    const ref = { ...SEED_REFERENCE, contractPrices: SEED_REFERENCE.contractPrices.map((c) => (c.siteId === "KURUMAN" && c.accountId === "COMBINED" ? { ...c, price: D("30.50") } : c)) };
    const r = reconcile(base({ reference: ref, settings: { ...DEFAULT_SETTINGS, contractPriceMismatch: "ERROR" }, transactions: [txn({ litres: "10" })], invoices: [invoice({ qty: "10" })] }));
    expect(r.matches[0]!.status).toBe("PRICE_VARIANCE");
    expect(r.matches[0]!.issues).toEqual(["CONTRACT_PRICE"]);
  });

  it("flags an invoice whose total does not equal qty x price (amount variance + arithmetic error)", () => {
    const r = reconcile(base({ transactions: [txn({ litres: "100" })], invoices: [invoice({ qty: "100", excl: "3072.10" })] }));
    expect(r.matches[0]!.status).toBe("AMOUNT_VARIANCE");
    expect(r.exceptions.filter((e) => e.code === "INVOICE_ARITHMETIC").length).toBeGreaterThan(0);
  });

  it("pairs a mid-day price change to two invoice lines by price", () => {
    const inv = invoice({ qty: "100", price: "30.72" });
    const inv2 = invoice({ qty: "50", price: "31.10" });
    const r = reconcile(base({ transactions: [txn({ litres: "100", price: "30.72" }), txn({ litres: "50", price: "31.10" })], invoices: [inv, inv2] }));
    expect(r.matches.map((m) => m.status)).toEqual(["MATCHED", "MATCHED"]);
    expect(r.integrity.ok).toBe(true);
  });

  it("includes reversals with their sign", () => {
    const r = reconcile(base({ transactions: [txn({ litres: "100" }), txn({ litres: "-20" })], invoices: [invoice({ qty: "80" })] }));
    expect(r.matches[0]!.status).toBe("MATCHED");
    expect(r.exceptions.some((e) => e.code === "REVERSAL")).toBe(true);
  });

  it("never drops an unmapped transaction: it becomes an ERROR exception and stays out of totals", () => {
    const r = reconcile(base({ transactions: [txn({ litres: "10", depot: "Unknown Depot" }), txn({ litres: "10" })], invoices: [invoice({ qty: "10" })] }));
    expect(r.matches[0]!.status).toBe("MATCHED");
    const u = r.exceptions.filter((e) => e.code === "UNMAPPED_TRANSACTION");
    expect(u).toHaveLength(1);
    expect(u[0]!.severity).toBe("ERROR");
    expect(r.totals.transactionsInScope).toBe(2);
    expect(r.totals.transactionsUnmapped).toBe(1);
    expect(r.integrity.ok).toBe(true);
  });

  it("honours exclusion rules and lists excluded rows", () => {
    const ref = { ...SEED_REFERENCE, mappingRules: [...SEED_REFERENCE.mappingRules, { id: "X", profileCode: "FMS", depotValue: "Internal Tank", fleetGroup: null, siteId: null, accountId: null, exclude: true, excludeReason: "Internal transfer" }] };
    const r = reconcile(base({ reference: ref, transactions: [txn({ litres: "5", depot: "Internal Tank" })] }));
    expect(r.excluded).toEqual([{ transactionId: expect.any(String), reason: "Internal transfer" }]);
    expect(r.matches).toEqual([]);
    expect(r.integrity.ok).toBe(true);
  });

  it("explains a shortfall with the exact transaction(s) missing from the invoice", () => {
    const t = [txn({ litres: "100.00" }), txn({ litres: "37.45", externalId: "MISSING" }), txn({ litres: "60.00" })];
    const r = reconcile(base({ transactions: t, invoices: [invoice({ qty: "160.00" })] }));
    const m = r.matches[0]!;
    expect(m.status).toBe("QTY_VARIANCE");
    const d = m.diagnostics.find((x) => x.code === "MISSING_TRANSACTIONS_EXPLAIN");
    expect(d?.transactionIds).toEqual(["FMS:MISSING"]);
  });

  it("explains an over-bill with a next-day transaction billed early", () => {
    const t = [txn({ litres: "100" }), txn({ litres: "44.44", date: "2026-11-27", externalId: "NEXTDAY" })];
    const r = reconcile(base({ transactions: t, invoices: [invoice({ qty: "144.44" })] }));
    const d = r.matches[0]!.diagnostics.find((x) => x.code === "EXTRA_TRANSACTIONS_EXPLAIN");
    expect(d?.transactionIds).toEqual(["FMS:NEXTDAY"]);
  });

  it("detects litres billed under another account (misallocation)", () => {
    const t = [txn({ litres: "100" }), txn({ litres: "25", fleetGroup: "QUADS", price: "30.72" })];
    const r = reconcile(base({ transactions: t, invoices: [invoice({ qty: "125" })] }));
    const quads = r.matches.find((m) => m.accountId === "QUADS")!;
    expect(quads.status).toBe("UNINVOICED");
    expect(quads.diagnostics.map((d) => d.code)).toContain("BILLED_UNDER_OTHER_GROUP");
  });

  it("flags two different invoices for the same day/site/account and notes they add up together", () => {
    const r = reconcile(base({ transactions: [txn({ litres: "150" })], invoices: [invoice({ qty: "100" }), invoice({ qty: "50" })] }));
    expect(r.matches.map((m) => m.status).sort()).toEqual(["NO_TRANSACTIONS", "QTY_VARIANCE"]);
    expect(r.matches.every((m) => m.diagnostics.some((d) => d.code === "LINES_COMBINED_MATCH"))).toBe(true);
  });

  it("raises an ERROR for an invoice it cannot resolve, holding its lines", () => {
    const r = reconcile(base({ invoices: [invoice({ qty: "10", customer: "SOMEONE ELSE" })] }));
    const e = r.exceptions.find((x) => x.code === "INVOICE_UNRESOLVED")!;
    expect(e.severity).toBe("ERROR");
    expect(e.message).toContain("SOMEONE ELSE");
    expect(r.matches).toEqual([]);
    expect(r.integrity.ok).toBe(true);
  });

  it("warns when the reference date disagrees with the invoice date", () => {
    const r = reconcile(base({ transactions: [txn({ litres: "10" })], invoices: [invoice({ qty: "10", reference: "KURUMAN - 25/11/2026" })] }));
    expect(r.exceptions.some((e) => e.code === "INVOICE_DATE_MISMATCH")).toBe(true);
  });

  it("respects the batch period and scope", () => {
    const t = [txn({ litres: "10" }), txn({ litres: "20", date: "2026-11-27" }), txn({ litres: "30", depot: "Middelburg", profileCode: "RPS", price: "30.52" })];
    const r = reconcile(base({ transactions: t, scope: { siteIds: ["KURUMAN"] } }));
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]!.transactionLitres.toFixed()).toBe("10");
    expect(r.integrity.ok).toBe(true);
  });

  it("integrity check catches a tampered result", () => {
    const input = base({ transactions: [txn({ litres: "10" }), txn({ litres: "20" })], invoices: [invoice({ qty: "30" })] });
    const r = reconcile(input);
    expect(r.integrity.ok).toBe(true);
    const txnById = new Map(input.transactions.map((t) => [t.id, t]));
    const scopedTxnIds = input.transactions.map((t) => t.id);
    const scopedLineIds = input.invoices.flatMap((i) => i.lines.map((l) => l.id));
    const categoryIds = SEED_REFERENCE.categories.map((c) => c.id);

    // 1) a transaction dropped from its match
    const dropped = { ...r.matches[0]!, transactionIds: r.matches[0]!.transactionIds.slice(1) };
    let res = checkIntegrity({ ...r, matches: [dropped], scopedTxnIds, scopedLineIds, txnById, categoryIds });
    expect(res.ok).toBe(false);
    expect(res.failures.join("\n")).toContain("accounted for 0 times");

    // 2) litres altered
    const altered = { ...r.matches[0]!, transactionLitres: D("31") };
    res = checkIntegrity({ ...r, matches: [altered], scopedTxnIds, scopedLineIds, txnById, categoryIds });
    expect(res.failures.join("\n")).toContain("litres do not recompute");

    // 3) totals altered
    res = checkIntegrity({ ...r, totals: { ...r.totals, invoicedExclTotal: D("1") }, scopedTxnIds, scopedLineIds, txnById, categoryIds });
    expect(res.failures.join("\n")).toContain("invoicedExclTotal");
  });
});

describe("fuel split", () => {
  it("allocates amounts with largest-remainder rounding so parts always sum to the whole", () => {
    expect(allocate(D("100.00"), [D("1"), D("1"), D("1")], 2).map((d) => d.toFixed(2))).toEqual(["33.34", "33.33", "33.33"]);
    expect(allocate(D("0.05"), [D("10"), D("10")], 2).map((d) => d.toFixed(2))).toEqual(["0.03", "0.02"]);
    const parts = allocate(D("116062.29"), [D("1234.57"), D("2537.36")], 2);
    expect(parts.reduce((a, p) => a.plus(p), D("0")).toFixed(2)).toBe("116062.29");
    // reversals (negative weights) still sum exactly
    const neg = allocate(D("2457.60"), [D("100"), D("-20")], 2);
    expect(neg.reduce((a, p) => a.plus(p), D("0")).toFixed(2)).toBe("2457.60");
  });

  it("never puts a transaction in a category no rule chose: it is UNCATEGORISED and blocks with one error per vehicle", () => {
    // Drop the Combined fleet-group rule so plain Combined vehicles match nothing.
    const ref = { ...SEED_REFERENCE, categoryRules: SEED_REFERENCE.categoryRules.filter((r) => r.id !== "CAT_COMBINED") };
    const a = txn({ litres: "60" });
    a.vehicle = "NEW TRUCK";
    const b = txn({ litres: "40" });
    b.vehicle = "new  truck ";
    const c = txn({ litres: "50" });
    c.vehicle = "AUTOFORCE";
    const r = reconcile(base({ reference: ref, transactions: [a, b, c], invoices: [invoice({ qty: "150" })] }));
    expect(categorize(a, ref).categoryId).toBe(UNCATEGORISED);
    const errs = r.exceptions.filter((e) => e.code === "UNCATEGORISED_TRANSACTION");
    expect(errs).toHaveLength(1);
    expect(errs[0]!.severity).toBe("ERROR");
    expect(errs[0]!.transactionIds!.sort()).toEqual([a.id, b.id].sort());
    expect(errs[0]!.message).toContain("100.00 L");
    // The fuel is still fully accounted for, visibly, under Uncategorised.
    const split = r.totals.categorySplit.find((s) => s.categoryId === UNCATEGORISED)!;
    expect(split.transactionCount).toBe(2);
    expect(split.litres.toFixed(2)).toBe("100.00");
    expect(r.integrity.ok).toBe(true);
    // With the seed rules everything is categorised and nothing is raised.
    const ok = reconcile(base({ transactions: [txn({ litres: "100" })], invoices: [invoice({ qty: "100" })] }));
    expect(ok.exceptions.some((e) => e.code === "UNCATEGORISED_TRANSACTION")).toBe(false);
    expect(ok.totals.categorySplit.some((s) => s.categoryId === UNCATEGORISED)).toBe(false);
  });

  it("classifies by ordered rules; Combined fleet-group leftovers go to COMBINED by an explicit rule", () => {
    const own = txn({ litres: "10", fleetGroup: "COMBINED" });
    own.vehicle = "AUTOFORCE ";
    const sub = txn({ litres: "10" });
    sub.vehicle = "autoforce sub - vosloo";
    const bowser = txn({ litres: "10" });
    bowser.vehicle = "AUTOFORCE- KURUMAN BOWSER";
    const quad = txn({ litres: "10", fleetGroup: "QUADS" });
    quad.vehicle = "AUTOFORCE";
    expect([own, sub, bowser, quad].map((t) => categorize(t, SEED_REFERENCE).categoryId)).toEqual(["OWN_FLEET", "SUBCONTRACTORS", "COMBINED", "QUADS"]);
  });

  it("splits a match in a rounding-sensitive case and still ties to the expected amount", () => {
    const a = txn({ litres: "33.33", price: "30.7777" });
    a.vehicle = "AUTOFORCE";
    const b = txn({ litres: "33.33", price: "30.7777" });
    b.vehicle = "AUTOFORCE SUB - X";
    const c = txn({ litres: "33.34", price: "30.7777" });
    c.vehicle = "BOWSER";
    const r = reconcile(base({ transactions: [a, b, c], invoices: [invoice({ qty: "100", price: "30.7777", dp: 2 })] }));
    const m = r.matches[0]!;
    expect(m.status).toBe("MATCHED");
    expect(m.categorySplit.reduce((s, x) => s.plus(x.amount), D("0")).eq(m.expectedAmount!)).toBe(true);
    expect(r.integrity.ok).toBe(true);
  });
});

describe("helpers", () => {
  it("splits invoice references", () => {
    expect(splitReference("MARKMAN RR - 23/11/2026")).toEqual({ label: "MARKMAN RR", date: "2026-11-23" });
    expect(splitReference("MIDDELBURG RPS - 23/11/2026")).toEqual({ label: "MIDDELBURG RPS", date: "2026-11-23" });
    expect(splitReference("KURUMAN")).toEqual({ label: "KURUMAN", date: null });
  });

  it("subset search finds exact combinations deterministically", () => {
    const c = ["10.10", "20.20", "30.33", "5.05"].map((l, i) => ({ id: `t${i}`, litres: D(l) }));
    expect(findSubsets(c, D("35.38"), D("0"), 3).solutions).toEqual([["t2", "t3"]]);
    expect(findSubsets(c, D("35.35"), D("0"), 3).solutions).toEqual([["t0", "t1", "t3"]]);
    expect(findSubsets(c, D("1"), D("0"), 3).solutions).toEqual([]);
  });
});
