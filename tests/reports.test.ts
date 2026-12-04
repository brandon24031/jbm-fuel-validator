import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/money";
import { claim, largestVariances, monthlySplit, monthsBetween, spendBySite, variancesByMonth, vehicleUsage, type ReportMatch, type ReportTxn } from "@/lib/reports/aggregate";

const D = (s: string) => new Decimal(s);
function match(p: Partial<ReportMatch> & { key: string; businessDate: string }): ReportMatch {
  return {
    month: p.businessDate.slice(0, 7), supplierId: "JBM", supplierName: "JBM Fuels", siteId: "KURUMAN", siteName: "Kuruman", accountId: "COMBINED", accountName: "Combined",
    status: "MATCHED", transactionCount: 2, litres: D("100"), expectedAmount: D("3072.00"), invoiceNumber: "INV1", invoiceQuantity: D("100"), invoiceExclTotal: D("3072.00"), invoiceInclTotal: D("3532.80"),
    litreVariance: D("0"), amountVariance: D("0"),
    categorySplit: [{ categoryId: "OWN_FLEET", transactionCount: 1, litres: D("60"), amount: D("1843.20") }, { categoryId: "QUADS", transactionCount: 1, litres: D("40"), amount: D("1228.80") }],
    batchId: "b1", batchNumber: 1, provisional: false, ...p,
  };
}

describe("reports: which batch's figures count", () => {
  it("counts each key once, for the first batch in priority order", () => {
    const approved = { id: "a", items: [{ k: "d1", from: "a" }, { k: "d2", from: "a" }] };
    const review = { id: "r", items: [{ k: "d2", from: "r" }, { k: "d3", from: "r" }] };
    expect(claim([approved, review], (x) => x.k).map((x) => `${x.k}:${x.from}`)).toEqual(["d1:a", "d2:a", "d3:r"]);
  });
  it("keeps every item of the winning batch even if it repeats a key within itself", () => {
    // A batch never repeats a key, but if it did, its own rows are not silently dropped.
    expect(claim([{ id: "a", items: [{ k: "x" }, { k: "x" }] }], (x) => x.k)).toHaveLength(2);
  });
});

describe("reports: aggregation", () => {
  const ms = [
    match({ key: "k1", businessDate: "2026-11-26" }),
    match({ key: "k2", businessDate: "2026-11-27", status: "QTY_VARIANCE", invoiceQuantity: D("101"), invoiceExclTotal: D("3102.72"), invoiceInclTotal: D("3568.13"), litreVariance: D("1"), amountVariance: D("30.72"), invoiceNumber: "INV2" }),
    match({ key: "k3", businessDate: "2026-12-01", status: "UNINVOICED", siteId: "MARKMAN", siteName: "Markman", invoiceNumber: null, invoiceQuantity: null, invoiceExclTotal: null, invoiceInclTotal: null, litreVariance: null, amountVariance: null, provisional: true }),
  ];

  it("lists every month in the range, including empty ones", () => {
    expect(monthsBetween("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(monthsBetween("2026-12", "2026-12")).toEqual(["2026-12"]);
  });

  it("splits fuel per month and category exactly, and the total row adds up", () => {
    const { rows, total } = monthlySplit(ms, monthsBetween("2026-10", "2026-12"), ["QUADS", "OWN_FLEET"]);
    expect(rows.map((r) => r.month)).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(rows[0]!.total.litres.isZero()).toBe(true);
    expect(rows[1]!.cells.OWN_FLEET!.litres.toFixed(2)).toBe("120.00");
    expect(rows[1]!.cells.QUADS!.amount.toFixed(2)).toBe("2457.60");
    expect(rows[2]!.provisional).toBe(true);
    expect(rows[1]!.provisional).toBe(false);
    expect(total.total.litres.toFixed(2)).toBe("300.00");
    expect(total.total.amount.toFixed(2)).toBe("9216.00");
    const byCat = Object.values(total.cells).reduce((a, c) => a.plus(c.amount), D("0"));
    expect(byCat.eq(total.total.amount)).toBe(true);
  });

  it("totals spend per site, counting invoices once and uninvoiced litres separately", () => {
    const rows = spendBySite(ms);
    expect(rows.map((r) => r.siteName)).toEqual(["Kuruman", "Markman"]);
    const k = rows[0]!;
    expect([k.groups, k.transactions, k.invoices]).toEqual([2, 4, 2]);
    expect(k.invoicedExcl.toFixed(2)).toBe("6174.72");
    expect(k.expectedAmount.toFixed(2)).toBe("6144.00");
    expect(k.amountVariance.toFixed(2)).toBe("30.72");
    expect(rows[1]!.uninvoicedLitres.toFixed(2)).toBe("100.00");
    expect(rows[1]!.invoices).toBe(0);
    expect(rows[1]!.amountVariance.toFixed(2)).toBe("-3072.00"); // uninvoiced fuel counts against, as in a batch's net variance
  });

  it("counts outcomes and net variances per month, and ranks the largest variances", () => {
    const v = variancesByMonth(ms, ["2026-11", "2026-12"]);
    expect(v[0]).toMatchObject({ groups: 2, matched: 1, qtyVariance: 1, uninvoiced: 0 });
    expect(v[0]!.netLitreVariance.toFixed(2)).toBe("1.00");
    expect(v[1]).toMatchObject({ groups: 1, uninvoiced: 1, provisional: true });
    expect(v[1]!.netLitreVariance.toFixed(2)).toBe("-100.00");
    expect(v[1]!.netAmountVariance.toFixed(2)).toBe("-3072.00");
    expect(largestVariances(ms, 10).map((m) => m.key)).toEqual(["k2"]);
  });

  it("sums fuel per vehicle, one row per fleet group + registration", () => {
    const t = (id: string, vehicle: string, litres: string, p: Partial<ReportTxn> = {}): ReportTxn => ({
      id, month: "2026-11", businessDate: "2026-11-26", vehicle, registration: "ABC123", fleetGroup: "COMBINED", categoryId: "OWN_FLEET", litres: D(litres), amount: D(litres).times("30.72"), provisional: false, ...p,
    });
    // FMS-style rows: the vehicle field is the fleet name, the registration is the vehicle.
    const rows = vehicleUsage([
      t("1", "AUTOFORCE", "100", { registration: "ABC 123" }), t("2", "AUTOFORCE", "50", { businessDate: "2026-11-28", registration: "ABC-123" }),
      t("3", "AUTOFORCE", "200", { registration: "XYZ999" }), t("4", "AUTOFORCE", "10", { registration: "ABC123", fleetGroup: "QUADS", categoryId: "QUADS" }),
      t("5", "Bowser 1", "5", { registration: "" }),
    ]);
    expect(rows.map((r) => `${r.fleetGroup}:${r.registration}:${r.litres.toFixed(0)}`)).toEqual(["COMBINED:XYZ999:200", "COMBINED:ABC123:150", "QUADS:ABC123:10", "COMBINED:BOWSER 1:5"]);
    expect(rows[1]).toMatchObject({ fills: 2, units: ["AUTOFORCE"], first: "2026-11-26", last: "2026-11-28" });
    expect(rows[1]!.averageFill.toFixed(2)).toBe("75.00");
    expect(rows[1]!.amount.toFixed(2)).toBe("4608.00");
  });
});
