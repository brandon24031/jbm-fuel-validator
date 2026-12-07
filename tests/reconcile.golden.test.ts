/**
 * Golden test: the real sample data must reconcile exactly as verified by hand.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { reconcile, type BatchResult } from "@/lib/reconcile/engine";
import { DEFAULT_SETTINGS, SEED_REFERENCE } from "@/lib/reference/seed";
import { RPS_PROFILE, FMS_PROFILE } from "@/lib/ingest/csv/profiles";
import type { FuelTransaction, Invoice } from "@/lib/domain/types";
import { resultHash } from "@/lib/reconcile/fingerprint";
import { HAS_SAMPLE, loadSampleInvoices, loadSampleTransactions } from "./helpers";

let txns: FuelTransaction[];
let invoices: Invoice[];

beforeAll(async () => {
  if (!HAS_SAMPLE) return;
  txns = loadSampleTransactions();
  invoices = await loadSampleInvoices();
});

const run = (from: string, to: string, t = txns) =>
  reconcile({ period: { from, to }, transactions: t, invoices, reference: SEED_REFERENCE, settings: DEFAULT_SETTINGS });

const row = (r: BatchResult, site: string, account: string) => {
  const m = r.matches.filter((x) => x.siteId === site && x.accountId === account);
  expect(m, `${site}/${account}`).toHaveLength(1);
  return m[0]!;
};

describe.skipIf(!HAS_SAMPLE)("golden: 26/11/2026", () => {
  it("matches all seven invoices exactly and flags PE Katanga as un-invoiced", () => {
    const r = run("2026-11-26", "2026-11-26");
    expect(r.integrity).toEqual({ ok: true, failures: [] });

    const expected: [string, string, string, string, string, string, number][] = [
      // site, account, invoice, litres, price, amount, decimals
      ["KURUMAN", "COMBINED", "INV0037199", "6614.66", "30.72", "203202.3552", 4],
      ["KURUMAN", "QUADS", "INV0037200", "3361.71", "30.97", "104112.1587", 4],
      ["MARKMAN", "COMBINED", "INV0037217", "1398.58", "29.76", "41621.7408", 4],
      ["MARKMAN", "QUADS", "INV0037218", "25880.40", "30.01", "776670.8040", 4],
      ["MARKMAN", "SUBCONTRACTORS", "INV0037219", "500.00", "29.76", "14880.0000", 4],
      ["MIDDELBURG", "COMBINED", "INV0004720", "250.00", "30.52", "7630.00", 2],
      ["MIDDELBURG", "QUADS", "INV0004721", "3771.93", "30.77", "116062.29", 2],
    ];
    for (const [site, account, inv, litres, price, amount, dp] of expected) {
      const m = row(r, site, account);
      expect(m.status, `${site}/${account} ${JSON.stringify(m.diagnostics)}`).toBe("MATCHED");
      expect(m.issues).toEqual([]);
      expect(m.invoiceNumber).toBe(inv);
      expect(m.transactionLitres.toFixed(2)).toBe(litres);
      expect(m.invoiceQuantity!.toFixed(2)).toBe(litres);
      expect(m.transactionUnitPrice!.toFixed(2)).toBe(price);
      expect(m.expectedAmount!.toFixed(dp)).toBe(amount);
      expect(m.invoiceExclTotal!.toFixed(dp)).toBe(amount);
      expect(m.litreVariance!.isZero()).toBe(true);
      expect(m.amountVariance!.isZero()).toBe(true);
    }

    // Invoice amount = round(sum litres x price), NOT the sum of per-row rounded amounts.
    const kc = row(r, "KURUMAN", "COMBINED");
    expect(kc.transactionAmountSum.toFixed(2)).toBe("203202.36");

    const pe = row(r, "PE_KATANGA", "COMBINED");
    expect(pe.status).toBe("UNINVOICED");
    expect(pe.transactionLitres.toFixed(2)).toBe("901.60");
    expect(pe.transactionCount).toBe(5);

    expect(r.matches).toHaveLength(8);
    expect(r.totals.matched).toBe(7);
    expect(r.totals.uninvoiced).toBe(1);
    expect(r.totals.variances).toBe(0);
    expect(r.exceptions.filter((e) => e.severity === "ERROR")).toEqual([]);
    expect(r.totals.invoicedExclTotal.toFixed(4)).toBe("1264179.3487");
    expect(r.totals.netLitreVariance.toFixed(2)).toBe("-901.60");
  });

  it("splits the fuel into QUADS / SUBCONTRACTORS / COMBINED / OWN FLEET, with amounts adding up exactly", () => {
    const r = run("2026-11-26", "2026-11-26");
    expect(r.integrity).toEqual({ ok: true, failures: [] });

    // Kuruman Combined invoice (6614.66 L) contains own fleet, bowsers/other and subcontractors.
    const split = (site: string, account: string) =>
      Object.fromEntries(row(r, site, account).categorySplit.map((s) => [s.categoryId, [s.transactionCount, s.litres.toFixed(2), s.amount.toFixed(4)]]));
    expect(split("KURUMAN", "COMBINED")).toEqual({
      OWN_FLEET: [14, "2364.26", "72630.0672"],
      COMBINED: [4, "3080.26", "94625.5872"],
      SUBCONTRACTORS: [2, "1170.14", "35946.7008"],
    });
    expect(split("KURUMAN", "QUADS")).toEqual({ QUADS: [14, "3361.71", "104112.1587"] });
    expect(split("MARKMAN", "SUBCONTRACTORS")).toEqual({ SUBCONTRACTORS: [1, "500.00", "14880.0000"] });

    // Batch split covers all four categories and adds up to the batch totals.
    expect(r.totals.categorySplit.map((s) => s.categoryId)).toEqual(["QUADS", "SUBCONTRACTORS", "COMBINED", "OWN_FLEET"]);
    const litres = r.totals.categorySplit.reduce((a, s) => a.plus(s.litres), r.totals.transactionLitres.minus(r.totals.transactionLitres));
    expect(litres.eq(r.totals.transactionLitres)).toBe(true);
    // AUTOFORCE PE - ... entries are subcontractors
    const pe = txns.filter((t) => t.vehicle.toUpperCase().startsWith("AUTOFORCE PE") && t.businessDate === "2026-11-27");
    const r27 = run("2026-11-27", "2026-11-27");
    expect(pe.length).toBeGreaterThan(0);
    for (const t of pe) expect(r27.transactionCategories[t.id]).toBe("SUBCONTRACTORS");
  });

  it("proves the date setting drives the result: Created At breaks both QUADS invoices and the diagnostic says why", () => {
    const createdAt = { ...RPS_PROFILE, timestamp: RPS_PROFILE.altTimestamp!, altTimestamp: RPS_PROFILE.timestamp };
    const r = run("2026-11-26", "2026-11-26", loadSampleTransactions([FMS_PROFILE, createdAt]));
    expect(r.integrity.ok).toBe(true);
    for (const site of ["MARKMAN", "MIDDELBURG"]) {
      const m = row(r, site, "QUADS");
      expect(m.status).toBe("QTY_VARIANCE");
      expect(m.diagnostics.map((d) => d.code)).toContain("ALT_DATE_MATCH");
    }
    expect(row(r, "MARKMAN", "QUADS").transactionLitres.toFixed(2)).toBe("26504.13");
    expect(row(r, "MIDDELBURG", "QUADS").transactionLitres.toFixed(2)).toBe("3641.93");
    expect(row(r, "KURUMAN", "COMBINED").status).toBe("MATCHED");
  });
});

describe.skipIf(!HAS_SAMPLE)("golden: whole sample", () => {
  it("gives exactly the same result whatever order the transactions and invoices arrive in", () => {
    for (const [from, to] of [["2026-11-18", "2026-11-25"], ["2026-11-26", "2026-12-01"]] as const) {
      const a = run(from, to);
      const b = reconcile({ period: { from, to }, transactions: [...txns].reverse(), invoices: [...invoices].reverse(), reference: SEED_REFERENCE, settings: DEFAULT_SETTINGS });
      expect(resultHash(b)).toBe(resultHash(a));
    }
  });

  it("26/11-01/12: integrity holds; days without invoices are un-invoiced, never silently matched", () => {
    const r = run("2026-11-26", "2026-12-01");
    expect(r.integrity).toEqual({ ok: true, failures: [] });
    expect(r.totals.matched).toBe(7);
    expect(r.matches.filter((m) => m.businessDate > "2026-11-26").every((m) => m.status === "UNINVOICED")).toBe(true);
    const total = txns.filter((t) => t.businessDate >= "2026-11-26" && t.businessDate <= "2026-12-01").length;
    expect(r.totals.transactionsInScope).toBe(total);
    // The two Deal Party PE fills (a depot with no site set up) are held as unmapped, never grouped or guessed.
    const unmapped = r.exceptions.filter((e) => e.code === "UNMAPPED_TRANSACTION");
    expect(unmapped.map((e) => e.message.split(" ")[2]).sort()).toEqual(["019938", "021114"]);
    expect(unmapped.every((e) => e.message.includes("Deal Party PE"))).toBe(true);
    expect(r.totals.transactionsMatchedToGroups).toBe(total - 2);
  });

  it("18/11-25/11: identical duplicate PDFs are counted once; re-issued invoices with changed contents block, none counted", () => {
    const r = run("2026-11-18", "2026-11-25");
    expect(r.integrity).toEqual({ ok: true, failures: [] });

    // The two byte-identical PDFs ("...113931.327.pdf" and "... (1).pdf") -> one copy counted, the other flagged.
    const dups = r.exceptions.filter((e) => e.code === "DUPLICATE_INVOICE");
    expect(dups.map((e) => e.message.split(" ")[1]).sort()).toEqual([
      "INV0004699", "INV0004700", "INV0004701", "INV0037133", "INV0037134", "INV0037151",
    ]);

    // JBM re-issued four invoices under the same numbers, moving litres COMBINED -> SUBCONTRACTORS.
    const conflicts = r.exceptions.filter((e) => e.code === "DUPLICATE_INVOICE_CONFLICT");
    expect(conflicts.map((e) => e.message.split(" ")[1]).sort()).toEqual(["INV0037120", "INV0037122", "INV0037150", "INV0037152"]);
    expect(conflicts.every((e) => e.severity === "ERROR" && e.holdsRecords)).toBe(true);
    const counted = new Set(r.matches.map((m) => m.invoiceNumber));
    for (const n of ["INV0037120", "INV0037122", "INV0037150", "INV0037152"]) expect(counted.has(n)).toBe(false);
    // every invoice number appears in at most one match
    const nums = r.matches.filter((m) => m.invoiceNumber).map((m) => m.invoiceNumber!);
    expect(new Set(nums).size).toBe(nums.length);
    // With the November exports every invoice line has its transactions (Middelburg up to 20/11 from FMS "Middelburg Truckstop").
    expect(r.matches.some((m) => m.status === "NO_TRANSACTIONS")).toBe(false);
    expect(r.totals.matched).toBe(24);
    // Verified by hand: Markman Subcontractors is billed one 300 L fill short on four days (three 300 L fills qualify
    // each day, so the system lists them and does not guess), and Kuruman Quads 24/11 bills a 250.30 L fill of 23/11 or 25/11.
    const v = r.matches.filter((m) => m.status !== "MATCHED" && m.status !== "UNINVOICED").map((m) => [m.businessDate, m.siteId, m.accountId, m.status, m.invoiceNumber, m.litreVariance!.toFixed(2)]);
    expect(v).toEqual([
      ["2026-11-18", "MARKMAN", "SUBCONTRACTORS", "QTY_VARIANCE", "INV0036970", "-300.00"],
      ["2026-11-19", "MARKMAN", "SUBCONTRACTORS", "QTY_VARIANCE", "INV0037001", "-300.00"],
      ["2026-11-21", "MARKMAN", "SUBCONTRACTORS", "QTY_VARIANCE", "INV0037077", "-300.00"],
      ["2026-11-22", "MARKMAN", "SUBCONTRACTORS", "QTY_VARIANCE", "INV0037076", "-300.00"],
      ["2026-11-24", "KURUMAN", "QUADS", "QTY_VARIANCE", "INV0037134", "250.30"],
    ]);
    for (const m of r.matches.filter((x) => x.status === "QTY_VARIANCE")) expect(m.diagnostics.length).toBeGreaterThan(0);
  });
});
