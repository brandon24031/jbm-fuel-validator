import type { Decimal, RoundingMode } from "@/lib/money";

/** ISO calendar date, YYYY-MM-DD */
export type IsoDate = string;
/** Naive local wall-clock timestamp, YYYY-MM-DDTHH:mm:ss (no timezone). */
export type LocalTimestamp = string;

/* ------------------------------------------------------------------ */
/* Reference data / configuration                                      */
/* ------------------------------------------------------------------ */

export interface Supplier {
  id: string;
  name: string;
  /** Upper-cased names as printed on invoices ("JBM FUELS"). */
  nameAliases: string[];
  vatNumbers: string[];
  /** Overrides decimals inferred from the invoice text, if set. */
  amountDecimals?: number;
}

export interface Site {
  id: string;
  supplierId: string;
  name: string;
  /**
   * Tokens identifying the site on an invoice. Compared (normalised, exact)
   * to the invoice reference label, e.g. "MARKMAN RR - 23/11/2026" -> "MARKMAN RR".
   */
  invoiceReferenceTokens: string[];
  /** Fallback: tokens that must appear in the line description. */
  invoiceDescriptionTokens: string[];
}

export interface FleetAccount {
  id: string;
  /** Fleet group code produced by import detection: COMBINED / QUADS / SUBCONTRACTORS */
  code: string;
  name: string;
  /** Upper-cased customer names as printed on invoices ("AUTOFORCE (QUADS)"). */
  invoiceCustomerAliases: string[];
}

export interface MappingRule {
  id: string;
  profileCode: string;
  /** Depot value from the export, compared trimmed + case-insensitive. */
  depotValue: string;
  /** Restrict the rule to one fleet group; null = any. */
  fleetGroup: string | null;
  siteId: string | null;
  /** Override account; null = account whose code equals the fleet group. */
  accountId: string | null;
  exclude: boolean;
  excludeReason?: string;
}

export interface ContractPrice {
  siteId: string;
  accountId: string;
  price: Decimal;
  effectiveFrom: IsoDate;
  /** inclusive; null = open ended */
  effectiveTo: IsoDate | null;
}

export interface ValidationSettings {
  litreTolerance: Decimal;
  amountTolerance: Decimal;
  roundingMode: RoundingMode;
  /** Max allowed |litres x price - amount| on a single export row before warning. */
  rowAmountTolerance: Decimal;
  /** Contract price differing from invoice price: error (status) or warning only. */
  contractPriceMismatch: "ERROR" | "WARNING";
  /** Days either side searched by the discrepancy diagnostics. */
  diagnosticDays: number;
  /** Max combination size for the subset-sum diagnostic. */
  diagnosticMaxCombination: number;
}

/** Fuel split category for reporting, e.g. QUADS / SUBCONTRACTORS / COMBINED / OWN FLEET. */
export interface FuelCategory {
  id: string;
  name: string;
}

/** Ordered rule assigning a transaction to a fuel category. First match wins. */
export interface CategoryRule {
  id: string;
  field: "fleetGroup" | "vehicle" | "registration" | "depot";
  operator: "equals" | "startsWith" | "contains";
  value: string;
  categoryId: string;
}

export interface ReferenceData {
  suppliers: Supplier[];
  sites: Site[];
  accounts: FleetAccount[];
  mappingRules: MappingRule[];
  contractPrices: ContractPrice[];
  categories: FuelCategory[];
  categoryRules: CategoryRule[];
}

/* ------------------------------------------------------------------ */
/* Transactions                                                        */
/* ------------------------------------------------------------------ */

export interface FuelTransaction {
  /** Stable unique id within a batch (DB id, or profile:externalId). */
  id: string;
  profileCode: string;
  sourceFile: string;
  sourceRow: number;
  externalId: string;
  /** Date used for invoicing (per profile setting). */
  businessDate: IsoDate;
  timestamp: LocalTimestamp;
  /** Business date under the profile's alternative date field, if any (diagnostics). */
  altBusinessDate: IsoDate | null;
  depot: string;
  fleetGroup: string | null;
  registration: string;
  vehicle: string;
  /** Positive = fuel dispensed, negative = reversal. */
  litres: Decimal;
  unitPrice: Decimal;
  amount: Decimal;
  /** Source transaction type, if the export has one. */
  type: string | null;
}

/* ------------------------------------------------------------------ */
/* Invoices                                                            */
/* ------------------------------------------------------------------ */

export type ExtractionMethod = "TEXT" | "AI" | "MANUAL";

export interface InvoiceLine {
  id: string;
  lineNo: number;
  description: string;
  quantity: Decimal;
  unitPrice: Decimal;
  discountPercent: Decimal;
  vatPercent: Decimal;
  exclTotal: Decimal;
  inclTotal: Decimal;
}

export interface Invoice {
  id: string;
  number: string;
  /** As printed, e.g. "TAX INVOICE" or "COPY TAX INVOICE". */
  documentTitle: string;
  /** Reprinted copy: never counted if the original is also present. */
  isCopy: boolean;
  date: IsoDate;
  dueDate: IsoDate | null;
  reference: string;
  supplierName: string;
  supplierVatNumber: string | null;
  customerName: string;
  customerVatNumber: string | null;
  totalDiscount: Decimal;
  totalExclusive: Decimal;
  totalVat: Decimal;
  grandTotal: Decimal;
  /** Decimal places the supplier prints amounts with (2 or 4 in the samples). */
  amountDecimals: number;
  lines: InvoiceLine[];
  sourceFile: string;
  sourcePages: number[];
  extractionMethod: ExtractionMethod;
  /** Result of the independent AI read of the PDF (absent = not tracked, e.g. in tests). */
  crossCheckStatus?: CrossCheckStatus;
}

export type CrossCheckStatus = "PENDING" | "AGREED" | "DISAGREED" | "FAILED" | "SKIPPED";
