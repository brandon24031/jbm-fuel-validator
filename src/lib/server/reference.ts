import "server-only";
import { Decimal } from "@/lib/money";
import type { ReferenceData } from "@/lib/domain/types";
import type { ExportProfile } from "@/lib/ingest/csv/profiles";
import type { InvoiceTemplate } from "@/lib/ingest/invoice/template";
import { prisma } from "./db";

/** Load all reference data the engine needs, converted to domain types. */
export async function loadReferenceData(): Promise<ReferenceData> {
  const [suppliers, sites, accounts, rules, prices, categories, categoryRules, defaults] = await Promise.all([
    prisma.supplier.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    prisma.site.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    prisma.fleetAccount.findMany({ orderBy: { code: "asc" } }),
    prisma.mappingRule.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.contractPrice.findMany(),
    prisma.fuelCategory.findMany({ orderBy: { sortOrder: "asc" } }),
    prisma.categoryRule.findMany({ orderBy: { sortOrder: "asc" } }),
    prisma.setting.findUnique({ where: { key: "fuelSplit" } }),
  ]);
  const defaultCategoryId = ((defaults?.value as { defaultCategoryId?: string } | null)?.defaultCategoryId ?? categories[0]?.id) || "UNCATEGORISED";
  return {
    suppliers: suppliers.map((s) => ({
      id: s.id,
      name: s.name,
      nameAliases: s.nameAliases,
      vatNumbers: s.vatNumbers,
      amountDecimals: s.amountDecimals ?? undefined,
    })),
    sites: sites.map((s) => ({
      id: s.id,
      supplierId: s.supplierId,
      name: s.name,
      invoiceReferenceTokens: s.invoiceReferenceTokens,
      invoiceDescriptionTokens: s.invoiceDescriptionTokens,
    })),
    accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, invoiceCustomerAliases: a.invoiceCustomerAliases })),
    mappingRules: rules.map((r) => ({
      id: r.id,
      profileCode: r.profileCode,
      depotValue: r.depotValue,
      fleetGroup: r.fleetGroup,
      siteId: r.siteId,
      accountId: r.accountId,
      exclude: r.exclude,
      excludeReason: r.excludeReason ?? undefined,
    })),
    contractPrices: prices.map((p) => ({
      siteId: p.siteId,
      accountId: p.accountId,
      price: new Decimal(p.price.toString()),
      effectiveFrom: p.effectiveFrom,
      effectiveTo: p.effectiveTo,
    })),
    categories: categories.map((c) => ({ id: c.id, name: c.name })),
    categoryRules: categoryRules.map((r) => ({
      id: r.id,
      field: r.field as ReferenceData["categoryRules"][number]["field"],
      operator: r.operator as ReferenceData["categoryRules"][number]["operator"],
      value: r.value,
      categoryId: r.categoryId,
    })),
    defaultCategoryId,
  };
}

export async function loadProfiles(): Promise<ExportProfile[]> {
  const rows = await prisma.exportProfile.findMany({ where: { active: true }, orderBy: { code: "asc" } });
  return rows.map((r) => ({ ...(r.config as unknown as ExportProfile), code: r.code, name: r.name }));
}

export async function loadTemplates(): Promise<InvoiceTemplate[]> {
  const rows = await prisma.invoiceTemplate.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } });
  return rows.map((r) => ({ ...(r.config as unknown as InvoiceTemplate), code: r.code, name: r.name }));
}

/** JSON-safe snapshot of reference data for storing with a batch. */
export function snapshotReference(ref: ReferenceData): unknown {
  return JSON.parse(JSON.stringify(ref, (_k, v) => (v instanceof Decimal ? v.toFixed() : v)));
}
