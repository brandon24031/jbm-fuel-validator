/**
 * Seed reference data and default settings, derived from the sample exports
 * and invoices. In the app these live in the database and are edited in
 * Settings; this module is the initial seed and the test fixture.
 */
import { Decimal } from "@/lib/money";
import type { ReferenceData, ValidationSettings } from "@/lib/domain/types";

export const DEFAULT_SETTINGS: ValidationSettings = {
  litreTolerance: new Decimal(0),
  amountTolerance: new Decimal(0),
  roundingMode: "HALF_UP",
  rowAmountTolerance: new Decimal("0.01"),
  contractPriceMismatch: "WARNING",
  diagnosticDays: 1,
  diagnosticMaxCombination: 3,
};

const price = (p: string) => new Decimal(p);
const FROM = "2026-11-01";

export const SEED_REFERENCE: ReferenceData = {
  suppliers: [
    { id: "JBM_FUELS", name: "JBM Fuels", nameAliases: ["JBM FUELS"], vatNumbers: ["4910313404"] },
    {
      id: "MIDDELBURG_TRUCKSTOP",
      name: "Middelburg Truckstop (Pty) Ltd",
      nameAliases: ["MIDDELBURG TRUCKSTOP (PTY) LTD", "MIDDELBURG TRUCKSTOP"],
      vatNumbers: ["464032475"],
    },
  ],
  sites: [
    { id: "KURUMAN", supplierId: "JBM_FUELS", name: "Kuruman", invoiceReferenceTokens: ["KURUMAN"], invoiceDescriptionTokens: ["KURUMAN DEPOT"] },
    {
      id: "MARKMAN",
      supplierId: "JBM_FUELS",
      name: "Markman (Ranger Road)",
      invoiceReferenceTokens: ["MARKMAN", "MARKMAN RR", "MARKMAN RANGER ROAD"],
      invoiceDescriptionTokens: ["MARKMAN DEPOT"],
    },
    // Billed on separate invoices not present in the samples; supplier assumed JBM Fuels (editable).
    { id: "PE_KATANGA", supplierId: "JBM_FUELS", name: "PE Katanga", invoiceReferenceTokens: ["PE KATANGA", "KATANGA"], invoiceDescriptionTokens: ["KATANGA"] },
    {
      id: "MIDDELBURG",
      supplierId: "MIDDELBURG_TRUCKSTOP",
      name: "Middelburg",
      invoiceReferenceTokens: ["MIDDELBURG", "MIDDELBURG RPS"],
      invoiceDescriptionTokens: ["DIESEL@MIDDELBURG"],
    },
  ],
  accounts: [
    { id: "COMBINED", code: "COMBINED", name: "Autoforce Combined", invoiceCustomerAliases: ["AUTOFORCE COMBINED", "KALAHARI AUTOFORCE PTY LTD"] },
    { id: "QUADS", code: "QUADS", name: "Autoforce Quads", invoiceCustomerAliases: ["AUTOFORCE (QUADS)", "AUTOFORCE QUADS"] },
    { id: "SUBCONTRACTORS", code: "SUBCONTRACTORS", name: "Autoforce Subcontractors", invoiceCustomerAliases: ["AUTOFORCE SUBCONTRACTORS"] },
  ],
  mappingRules: [
    { id: "FMS_KURUMAN", profileCode: "FMS", depotValue: "JBM Kuruman", fleetGroup: null, siteId: "KURUMAN", accountId: null, exclude: false },
    // Middelburg was on FMS ("Middelburg Truckstop") until 20/11/2026, then moved to RPS ("Middelburg"): same site.
    { id: "FMS_MIDDELBURG_TRUCKSTOP", profileCode: "FMS", depotValue: "Middelburg Truckstop", fleetGroup: null, siteId: "MIDDELBURG", accountId: null, exclude: false },
    { id: "FMS_PE_KATANGA", profileCode: "FMS", depotValue: "JBM PE Katanga", fleetGroup: null, siteId: "PE_KATANGA", accountId: null, exclude: false },
    { id: "RPS_MARKMAN", profileCode: "RPS", depotValue: "Markman Ranger Road", fleetGroup: null, siteId: "MARKMAN", accountId: null, exclude: false },
    { id: "RPS_MIDDELBURG", profileCode: "RPS", depotValue: "Middelburg", fleetGroup: null, siteId: "MIDDELBURG", accountId: null, exclude: false },
  ],
  contractPrices: [
    { siteId: "KURUMAN", accountId: "COMBINED", price: price("30.72"), effectiveFrom: FROM, effectiveTo: null },
    { siteId: "KURUMAN", accountId: "QUADS", price: price("30.97"), effectiveFrom: FROM, effectiveTo: null },
    { siteId: "PE_KATANGA", accountId: "COMBINED", price: price("30.72"), effectiveFrom: FROM, effectiveTo: null },
    { siteId: "MARKMAN", accountId: "COMBINED", price: price("29.76"), effectiveFrom: FROM, effectiveTo: null },
    { siteId: "MARKMAN", accountId: "QUADS", price: price("30.01"), effectiveFrom: FROM, effectiveTo: null },
    { siteId: "MARKMAN", accountId: "SUBCONTRACTORS", price: price("29.76"), effectiveFrom: FROM, effectiveTo: null },
    { siteId: "MIDDELBURG", accountId: "COMBINED", price: price("30.52"), effectiveFrom: FROM, effectiveTo: null },
    { siteId: "MIDDELBURG", accountId: "QUADS", price: price("30.77"), effectiveFrom: FROM, effectiveTo: null },
    { siteId: "MIDDELBURG", accountId: "SUBCONTRACTORS", price: price("30.52"), effectiveFrom: FROM, effectiveTo: null },
  ],
  // Fuel split. Rules are evaluated top to bottom; first match wins; editable in Settings.
  categories: [
    { id: "QUADS", name: "Quads" },
    { id: "SUBCONTRACTORS", name: "Subcontractors" },
    { id: "COMBINED", name: "Combined" },
    { id: "OWN_FLEET", name: "Own Fleet" },
  ],
  categoryRules: [
    { id: "CAT_QUADS", field: "fleetGroup", operator: "equals", value: "QUADS", categoryId: "QUADS" },
    { id: "CAT_SUBS", field: "fleetGroup", operator: "equals", value: "SUBCONTRACTORS", categoryId: "SUBCONTRACTORS" },
    { id: "CAT_SUB_NAME", field: "vehicle", operator: "startsWith", value: "AUTOFORCE SUB", categoryId: "SUBCONTRACTORS" },
    { id: "CAT_PE_NAME", field: "vehicle", operator: "startsWith", value: "AUTOFORCE PE", categoryId: "SUBCONTRACTORS" },
    { id: "CAT_AF_SUB", field: "vehicle", operator: "startsWith", value: "AF SUB", categoryId: "SUBCONTRACTORS" },
    { id: "CAT_OWN", field: "vehicle", operator: "equals", value: "AUTOFORCE", categoryId: "OWN_FLEET" },
    { id: "CAT_OWN_TYPO", field: "vehicle", operator: "equals", value: "AUROFORCE", categoryId: "OWN_FLEET" },
    // Whatever is left in the Combined fleet group. A transaction no rule matches is UNCATEGORISED and blocks approval.
    { id: "CAT_COMBINED", field: "fleetGroup", operator: "equals", value: "COMBINED", categoryId: "COMBINED" },
  ],
};

/** Which TMS station names are which seeded site (editable under Reference data -> Sites). */
export const SEED_TMS_STATIONS: Record<string, string[]> = {
  KURUMAN: ["JBM Kuruman [JBMK]"],
  MARKMAN: ["JBM PE [JBMP]"],
  PE_KATANGA: ["JBM PE [JBMP]"],
  MIDDELBURG: ["JBM Middelburg [JBMM]"],
};
