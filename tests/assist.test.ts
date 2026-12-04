/**
 * The deterministic checks every AI-drafted set-up change must pass before a person can apply it:
 * it must fix the item it was drafted for, and change nothing else.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/money";
import { SEED_REFERENCE } from "@/lib/reference/seed";
import type { FuelTransaction, Invoice, ReferenceData } from "@/lib/domain/types";
import { verifyCategoryRule, verifyDepotMapping, verifyInvoiceSetup, verifyProfile, verifyTemplate, type InvoiceSetupProposal } from "@/lib/assist/verify";
import { extractPdfText } from "@/lib/ingest/invoice/pdfText";
import { STANDARD_TAX_INVOICE } from "@/lib/ingest/invoice/template";
import { parseInvoicePages } from "@/lib/ingest/invoice";
import { RPS_PROFILE, type ExportProfile } from "@/lib/ingest/csv/profiles";
import type { AiInvoice } from "@/lib/ingest/invoice/crosscheck";
import { HAS_SAMPLE, PDF_DIR } from "./helpers";

const D = (s: string) => new Decimal(s);
let n = 0;
function txn(p: Partial<FuelTransaction> = {}): FuelTransaction {
  n++;
  return {
    id: `FMS:T${n}`, profileCode: "FMS", sourceFile: "t.csv", sourceRow: n, externalId: `T${n}`, businessDate: "2026-11-26", timestamp: "2026-11-26T10:00:00",
    altBusinessDate: null, depot: "JBM Kuruman", fleetGroup: "COMBINED", registration: "REG", vehicle: "V", litres: D("100"), unitPrice: D("30.72"), amount: D("3072.00"), type: null, ...p,
  };
}
const ok = (r: { ok: boolean }) => r.ok;
const errors = (r: { messages: { level: string; text: string }[] }) => r.messages.filter((m) => m.level === "error").map((m) => m.text);

describe("AI suggestion checks: category rule", () => {
  // A fleet group no rule covers, so its vehicles are uncategorised.
  const ref: ReferenceData = { ...SEED_REFERENCE, accounts: [...SEED_REFERENCE.accounts, { id: "HIRE", code: "HIRE", name: "Hire", invoiceCustomerAliases: [] }] };
  const a = txn({ fleetGroup: "HIRE", vehicle: "HIRE TRUCK 1" });
  const b = txn({ fleetGroup: "HIRE", vehicle: "HIRE TRUCK 2" });
  const own = txn({ vehicle: "AUTOFORCE" });
  const all = [a, b, own];

  it("passes a rule that places exactly the vehicle it was drafted for", () => {
    const r = verifyCategoryRule({ field: "vehicle", operator: "equals", value: "hire truck 1", categoryId: "OWN_FLEET" }, ref, all, [a]);
    expect(ok(r)).toBe(true);
    expect(r.messages.some((m) => m.level === "warn")).toBe(false);
  });
  it("warns when the rule also catches other uncategorised vehicles", () => {
    const r = verifyCategoryRule({ field: "fleetGroup", operator: "equals", value: "HIRE", categoryId: "OWN_FLEET" }, ref, all, [a]);
    expect(ok(r)).toBe(true);
    expect(r.messages.find((m) => m.level === "warn")?.text).toContain("HIRE TRUCK 2");
  });
  it("fails a rule that does not cover its vehicle, or names an unknown category", () => {
    expect(errors(verifyCategoryRule({ field: "vehicle", operator: "equals", value: "SOMETHING ELSE", categoryId: "OWN_FLEET" }, ref, all, [a]))[0]).toContain("does not cover");
    expect(ok(verifyCategoryRule({ field: "vehicle", operator: "equals", value: "HIRE TRUCK 1", categoryId: "NOPE" }, ref, all, [a]))).toBe(false);
  });
});

describe("AI suggestion checks: depot mapping", () => {
  const u1 = txn({ depot: "JBM Upington" });
  const u2 = txn({ depot: "JBM Upington", fleetGroup: "QUADS" });
  const k = txn();
  const all = [u1, u2, k];
  it("passes a mapping that maps every transaction of the depot and nothing else, and warns about missing prices", () => {
    const r = verifyDepotMapping({ siteId: "MARKMAN", accountId: null, fleetGroup: null }, { profileCode: "FMS", depot: "JBM Upington" }, SEED_REFERENCE, all, [u1, u2]);
    expect(ok(r)).toBe(true);
    expect(r.messages.filter((m) => m.level === "ok").map((m) => m.text).join(" ")).toContain("Markman");
  });
  it("allows (with a warning) the same depot's other unmapped fleet groups being mapped too", () => {
    const r = verifyDepotMapping({ siteId: "KURUMAN", accountId: null, fleetGroup: null }, { profileCode: "FMS", depot: "JBM Upington" }, SEED_REFERENCE, all, [u1]);
    expect(ok(r)).toBe(true);
    expect(r.messages.find((m) => m.level === "warn" && m.text.startsWith("Also maps"))?.text).toContain("QUADS");
  });
  it("fails a mapping restricted to a fleet group that leaves some transactions unmapped", () => {
    const r = verifyDepotMapping({ siteId: "KURUMAN", accountId: null, fleetGroup: "QUADS" }, { profileCode: "FMS", depot: "JBM Upington" }, SEED_REFERENCE, all, [u1, u2]);
    expect(errors(r)[0]).toContain("still not be mapped");
  });
  it("fails a mapping that would change an already-mapped depot (ambiguous rules)", () => {
    const r = verifyDepotMapping({ siteId: "MARKMAN", accountId: null, fleetGroup: null }, { profileCode: "FMS", depot: "JBM Kuruman" }, SEED_REFERENCE, all, [u1]);
    expect(errors(r).join(" ")).toContain("already-mapped");
  });
});

describe("AI suggestion checks: invoice set-up", () => {
  const base: Invoice = {
    id: "i1", number: "INV1", documentTitle: "TAX INVOICE", isCopy: false, date: "2026-11-26", dueDate: null, reference: "KURUMAN - 26/11/2026",
    supplierName: "JBM FUELS", supplierVatNumber: "4910313404", customerName: "AUTOFORCE (COMB)", customerVatNumber: null,
    totalDiscount: D("0"), totalExclusive: D("3072"), totalVat: D("0"), grandTotal: D("3072"), amountDecimals: 2,
    lines: [{ id: "l1", lineNo: 1, description: "KURUMAN DEPOT DIESEL", quantity: D("100"), unitPrice: D("30.72"), discountPercent: D("0"), vatPercent: D("0"), exclTotal: D("3072"), inclTotal: D("3072") }],
    sourceFile: "f.pdf", sourcePages: [1], extractionMethod: "TEXT",
  };
  const keep: InvoiceSetupProposal = {
    supplier: { action: "existing", supplierId: SEED_REFERENCE.suppliers[0]!.id, newName: null, addNameAlias: null, addVatNumber: null },
    site: { action: "none", siteId: null, newName: null, addReferenceToken: null, addDescriptionToken: null },
    account: { accountId: null, addCustomerAlias: null },
  };
  it("passes adding the printed customer name to the right account", () => {
    const r = verifyInvoiceSetup({ ...keep, account: { accountId: "COMBINED", addCustomerAlias: "AUTOFORCE (COMB)" } }, SEED_REFERENCE, base, []);
    expect(errors(r)).toEqual([]);
    expect(r.messages[0]!.text).toContain("Combined");
  });
  it("fails when the change does not make the invoice recognisable", () => {
    expect(ok(verifyInvoiceSetup(keep, SEED_REFERENCE, base, []))).toBe(false);
  });
  it("fails when the change would alter how another invoice is recognised", () => {
    const other = { ...base, id: "i2", number: "INV2", customerName: "AUTOFORCE COMBINED" };
    // Adding the other invoice's customer name to QUADS makes it ambiguous.
    const r = verifyInvoiceSetup({ ...keep, account: { accountId: "QUADS", addCustomerAlias: "AUTOFORCE COMBINED" } }, SEED_REFERENCE, { ...base, customerName: "AUTOFORCE COMBINED" }, [other]);
    expect(ok(r)).toBe(false);
  });
});

describe("AI suggestion checks: export format", () => {
  const csv = [
    "Txn,When,Site,Plate,Unit,Litres,Rate,Value,Group",
    "A1,2026-11-26 08:00:00,JBM Kuruman,ABC123,TRUCK 1,100.00,30.72,3072.00,AUTOFORCE COMBINED",
    "A2,2026-11-26 09:30:00,JBM Kuruman,ABC124,TRUCK 2,50.00,30.72,1536.00,AUTOFORCE QUADS",
  ].join("\n");
  const draft: ExportProfile = {
    code: "NEWSYS", name: "New system", headerSignature: ["Txn", "When", "Site", "Litres", "Rate"],
    columns: { externalId: "Txn", depot: "Site", registration: "Plate", vehicle: "Unit", unitPrice: "Rate", amount: "Value", litres: "Litres" },
    timestamp: { kind: "datetime", column: "When" }, timestampOffsetHours: 0, businessDayCutoffHour: 0,
    fleetGroup: { column: "Group", valueMap: { "AUTOFORCE COMBINED": "COMBINED", "AUTOFORCE QUADS": "QUADS" }, filenameTokens: {} },
  };
  const codes = SEED_REFERENCE.accounts.map((a) => a.code);
  it("passes a format that reads every sample row and is recognised uniquely", () => {
    const r = verifyProfile(draft, csv, "new.csv", [RPS_PROFILE], codes);
    expect(errors(r)).toEqual([]);
    expect(r.preview!.length).toBe(3);
    expect(r.preview![1]).toEqual(["2", "A1", "2026-11-26", "JBM Kuruman", "COMBINED", "ABC123", "100", "30.72", "3072.00"]);
  });
  it("fails columns that are not in the file, unknown fleet groups, and duplicate codes", () => {
    expect(ok(verifyProfile({ ...draft, columns: { ...draft.columns, amount: "Amount" } }, csv, "new.csv", [RPS_PROFILE], codes))).toBe(false);
    expect(ok(verifyProfile({ ...draft, fleetGroup: { ...draft.fleetGroup, valueMap: { X: "NOPE" } } }, csv, "new.csv", [RPS_PROFILE], codes))).toBe(false);
    expect(ok(verifyProfile({ ...draft, code: "RPS" }, csv, "new.csv", [RPS_PROFILE], codes))).toBe(false);
  });
  it("fails a format whose rows cannot be read", () => {
    const bad = csv.replace("2026-11-26 08:00:00", "26/11/2026 08:00");
    expect(errors(verifyProfile(draft, bad, "new.csv", [RPS_PROFILE], codes)).join(" ")).toContain("cannot be read");
  });
});

describe.skipIf(!HAS_SAMPLE)("AI suggestion checks: invoice layout (real sample PDF)", () => {
  const load = async () => {
    const f = readdirSync(PDF_DIR).filter((x) => x.endsWith(".pdf")).sort()[0]!;
    return extractPdfText(new Uint8Array(readFileSync(join(PDF_DIR, f))));
  };
  const exactRead = (inv: Invoice): AiInvoice[] => [{
    number: inv.number, date: inv.date, reference: inv.reference, supplierVatNumber: inv.supplierVatNumber ?? "", customerName: inv.customerName, grandTotal: inv.grandTotal.toFixed(),
    lines: inv.lines.map((l) => ({ description: l.description, quantity: l.quantity.toFixed(), unitPrice: l.unitPrice.toFixed(), discountPercent: l.discountPercent.toFixed(), vatPercent: l.vatPercent.toFixed(), exclTotal: l.exclTotal.toFixed(), inclTotal: l.inclTotal.toFixed() })),
  }];

  it("passes a layout that reads the page, adds up, and agrees with the independent AI read", async () => {
    const pages = await load();
    const draft = { ...STANDARD_TAX_INVOICE, code: "DRAFT" };
    const inv = parseInvoicePages(pages, "x", [draft]).invoices[0]!;
    const r = verifyTemplate(draft, pages, [], 1, exactRead(inv));
    expect(errors(r)).toEqual([]);
  });
  it("fails when the AI read disagrees, when the AI read is missing, or when a label is wrong", async () => {
    const pages = await load();
    const draft = { ...STANDARD_TAX_INVOICE, code: "DRAFT" };
    const inv = parseInvoicePages(pages, "x", [draft]).invoices[0]!;
    const wrong = exactRead(inv);
    wrong[0]!.lines[0]!.quantity = "1.00";
    expect(errors(verifyTemplate(draft, pages, [], 1, wrong)).join(" ")).toContain("disagrees");
    expect(ok(verifyTemplate(draft, pages, [], 1, null))).toBe(false);
    expect(ok(verifyTemplate({ ...draft, totals: { ...draft.totals, grandTotal: "Grand Total Due" } }, pages, [], 1, exactRead(inv)))).toBe(false);
  });
});
