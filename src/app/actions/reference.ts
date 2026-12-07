"use server";
import { z } from "zod";
import { requirePermission } from "@/lib/server/auth";
import { act, str, list } from "@/lib/server/action";
import { prisma } from "@/lib/server/db";
import { audit } from "@/lib/server/audit";

const to = (tab: string) => `/reference?tab=${tab}`;
const ISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");
const PRICE = z.string().regex(/^\d+(\.\d{1,4})?$/, "price must be a number with up to 4 decimals");
const nullable = (s: string) => (s ? s : null);

async function guard() {
  return requirePermission("reference.manage");
}

function friendly(e: unknown): never {
  const msg = e instanceof Error ? e.message : String(e);
  if (/Foreign key constraint/i.test(msg)) throw new Error("This record is still used by other records (mappings, prices or rules). Deactivate it instead, or remove those first.");
  throw e;
}

/* ---------- suppliers ---------- */
export async function saveSupplierAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const id = str(fd, "id");
    const data = {
      name: z.string().min(1).parse(str(fd, "name")),
      nameAliases: list(fd, "nameAliases"),
      vatNumbers: list(fd, "vatNumbers").map((v) => v.replace(/\s/g, "")),
      amountDecimals: str(fd, "amountDecimals") ? z.coerce.number().int().min(0).max(4).parse(str(fd, "amountDecimals")) : null,
      active: fd.get("active") === "on",
    };
    if (!data.nameAliases.length) data.nameAliases = [data.name];
    const row = id ? await prisma.supplier.update({ where: { id }, data }) : await prisma.supplier.create({ data: { ...data, id: str(fd, "newId") || undefined } });
    await audit(user, id ? "SUPPLIER_UPDATED" : "SUPPLIER_CREATED", "Supplier", row.id, data);
  }, { ok: "Supplier saved", to: to("suppliers") });
}

/* ---------- sites ---------- */
export async function saveSiteAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const id = str(fd, "id");
    const data = {
      name: z.string().min(1).parse(str(fd, "name")),
      supplierId: z.string().min(1, "supplier is required").parse(str(fd, "supplierId")),
      invoiceReferenceTokens: list(fd, "invoiceReferenceTokens"),
      invoiceDescriptionTokens: list(fd, "invoiceDescriptionTokens"),
      tmsStationNames: list(fd, "tmsStationNames"),
      active: fd.get("active") === "on",
      // Saving a site created from imported data is the administrator completing it.
      needsSetup: false,
    };
    const row = id ? await prisma.site.update({ where: { id }, data }) : await prisma.site.create({ data: { ...data, id: str(fd, "newId") || undefined } });
    await audit(user, id ? "SITE_UPDATED" : "SITE_CREATED", "Site", row.id, data);
  }, { ok: "Site saved", to: to("sites") });
}

/** A site created from imported data that is really an existing site (e.g. a TMS station name): move its depot
 *  mappings and TMS station names to that site and remove it. */
export async function mergeSiteAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const id = z.string().min(1).parse(str(fd, "id"));
    const intoId = z.string().min(1, "choose the site it is the same as").parse(str(fd, "intoId"));
    if (id === intoId) throw new Error("A site cannot be merged into itself");
    const result = await prisma.$transaction(async (tx) => {
      const [from, into] = await Promise.all([tx.site.findUniqueOrThrow({ where: { id } }), tx.site.findUniqueOrThrow({ where: { id: intoId } })]);
      if (await tx.contractPrice.count({ where: { siteId: id } })) throw new Error(`${from.name} has contract prices: move or delete them first`);
      const rules = await tx.mappingRule.updateMany({ where: { siteId: id }, data: { siteId: intoId } });
      const names = [...into.tmsStationNames];
      for (const n of from.tmsStationNames) if (!names.some((x) => x.trim().toUpperCase() === n.trim().toUpperCase())) names.push(n);
      await tx.site.update({ where: { id: intoId }, data: { tmsStationNames: names } });
      await tx.site.delete({ where: { id } });
      return { from: from.name, into: into.name, rules: rules.count, tmsStationNames: from.tmsStationNames };
    });
    await audit(user, "SITE_MERGED", "Site", intoId, { mergedSiteId: id, ...result });
  }, { ok: "Site merged", to: to("sites") });
}

/* ---------- fleet accounts ---------- */
export async function saveAccountAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const id = str(fd, "id");
    const data = {
      code: z.string().min(1).regex(/^[A-Z0-9_]+$/, "code: capitals, digits and _ only").parse(str(fd, "code").toUpperCase()),
      name: z.string().min(1).parse(str(fd, "name")),
      invoiceCustomerAliases: list(fd, "invoiceCustomerAliases"),
    };
    const row = id ? await prisma.fleetAccount.update({ where: { id }, data }) : await prisma.fleetAccount.create({ data: { ...data, id: data.code } });
    await audit(user, id ? "ACCOUNT_UPDATED" : "ACCOUNT_CREATED", "FleetAccount", row.id, data);
  }, { ok: "Fleet account saved", to: to("accounts") });
}

/* ---------- mapping rules ---------- */
export async function saveMappingAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const id = str(fd, "id");
    const exclude = fd.get("exclude") === "on";
    const data = {
      profileCode: z.string().min(1).parse(str(fd, "profileCode")),
      depotValue: z.string().min(1, "depot is required").parse(str(fd, "depotValue")),
      fleetGroup: nullable(str(fd, "fleetGroup")),
      siteId: exclude ? null : z.string().min(1, "site is required unless the rule excludes").parse(str(fd, "siteId")),
      accountId: exclude ? null : nullable(str(fd, "accountId")),
      exclude,
      excludeReason: exclude ? z.string().min(1, "give a reason for excluding").parse(str(fd, "excludeReason")) : null,
    };
    const row = id ? await prisma.mappingRule.update({ where: { id }, data }) : await prisma.mappingRule.create({ data });
    await audit(user, id ? "MAPPING_UPDATED" : "MAPPING_CREATED", "MappingRule", row.id, data);
  }, { ok: "Mapping saved", to: to("mappings") });
}

export async function deleteMappingAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const row = await prisma.mappingRule.delete({ where: { id: str(fd, "id") } });
    await audit(user, "MAPPING_DELETED", "MappingRule", row.id, row);
  }, { ok: "Mapping deleted", to: to("mappings") });
}

/* ---------- contract prices ---------- */
export async function saveContractPriceAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const id = str(fd, "id");
    const data = {
      siteId: z.string().min(1).parse(str(fd, "siteId")),
      accountId: z.string().min(1).parse(str(fd, "accountId")),
      price: PRICE.parse(str(fd, "price")),
      effectiveFrom: ISO.parse(str(fd, "effectiveFrom")),
      effectiveTo: str(fd, "effectiveTo") ? ISO.parse(str(fd, "effectiveTo")) : null,
    };
    if (data.effectiveTo && data.effectiveTo < data.effectiveFrom) throw new Error("Effective-to is before effective-from");
    const overlapping = await prisma.contractPrice.findMany({ where: { siteId: data.siteId, accountId: data.accountId, id: id ? { not: id } : undefined } });
    const clash = overlapping.find((p) => p.effectiveFrom <= (data.effectiveTo ?? "9999-12-31") && data.effectiveFrom <= (p.effectiveTo ?? "9999-12-31"));
    if (clash) throw new Error(`Overlaps the existing price R${clash.price.toString()} from ${clash.effectiveFrom}${clash.effectiveTo ? ` to ${clash.effectiveTo}` : ""}. End that one first.`);
    const row = id ? await prisma.contractPrice.update({ where: { id }, data }) : await prisma.contractPrice.create({ data });
    await audit(user, id ? "PRICE_UPDATED" : "PRICE_CREATED", "ContractPrice", row.id, data);
  }, { ok: "Contract price saved", to: to("prices") });
}

export async function deleteContractPriceAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const row = await prisma.contractPrice.delete({ where: { id: str(fd, "id") } });
    await audit(user, "PRICE_DELETED", "ContractPrice", row.id, { ...row, price: row.price.toString() });
  }, { ok: "Contract price deleted", to: to("prices") });
}

/* ---------- fuel split ---------- */
export async function saveCategoryAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const id = str(fd, "id");
    const name = z.string().min(1).parse(str(fd, "name"));
    const sortOrder = z.coerce.number().int().parse(str(fd, "sortOrder") || "0");
    const row = id
      ? await prisma.fuelCategory.update({ where: { id }, data: { name, sortOrder } })
      : await prisma.fuelCategory.create({ data: { id: name.toUpperCase().replace(/[^A-Z0-9]+/g, "_"), name, sortOrder } });
    await audit(user, id ? "CATEGORY_UPDATED" : "CATEGORY_CREATED", "FuelCategory", row.id, { name, sortOrder });
  }, { ok: "Fuel category saved", to: to("split") });
}

export async function deleteCategoryAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const id = str(fd, "id");
    await prisma.fuelCategory.delete({ where: { id } }).catch(friendly);
    await audit(user, "CATEGORY_DELETED", "FuelCategory", id);
  }, { ok: "Fuel category deleted", to: to("split") });
}

export async function saveCategoryRuleAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const id = str(fd, "id");
    const data = {
      sortOrder: z.coerce.number().int().parse(str(fd, "sortOrder") || "0"),
      field: z.enum(["fleetGroup", "vehicle", "registration", "depot"]).parse(str(fd, "field")),
      operator: z.enum(["equals", "startsWith", "contains"]).parse(str(fd, "operator")),
      value: z.string().min(1).parse(str(fd, "value")),
      categoryId: z.string().min(1).parse(str(fd, "categoryId")),
    };
    const row = id ? await prisma.categoryRule.update({ where: { id }, data }) : await prisma.categoryRule.create({ data });
    await audit(user, id ? "CATEGORY_RULE_UPDATED" : "CATEGORY_RULE_CREATED", "CategoryRule", row.id, data);
  }, { ok: "Rule saved", to: to("split") });
}

export async function deleteCategoryRuleAction(fd: FormData) {
  await act(async () => {
    const user = await guard();
    const row = await prisma.categoryRule.delete({ where: { id: str(fd, "id") } });
    await audit(user, "CATEGORY_RULE_DELETED", "CategoryRule", row.id, row);
  }, { ok: "Rule deleted", to: to("split") });
}

/* ---------- export profiles & invoice templates (JSON) ---------- */
export async function saveJsonConfigAction(fd: FormData) {
  const kind = z.enum(["profile", "template"]).parse(str(fd, "kind"));
  await act(async () => {
    const user = await guard();
    const code = z.string().min(1).regex(/^[A-Z0-9_]+$/, "code: capitals, digits and _ only").parse(str(fd, "code").toUpperCase());
    const name = z.string().min(1).parse(str(fd, "name"));
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(str(fd, "config"));
    } catch {
      throw new Error("The configuration is not valid JSON");
    }
    if (typeof config !== "object" || config === null || Array.isArray(config)) throw new Error("The configuration must be a JSON object");
    config = { ...config, code, name };
    const active = fd.get("active") === "on";
    if (kind === "profile") {
      for (const k of ["headerSignature", "columns", "timestamp"]) if (!(k in config)) throw new Error(`Export profile is missing "${k}"`);
      await prisma.exportProfile.upsert({ where: { code }, create: { code, name, config: config as object, active }, update: { name, config: config as object, active } });
    } else {
      for (const k of ["titles", "copyTitles", "header", "parties", "columns", "totals", "columnTolerance", "wrapDistance"]) if (!(k in config)) throw new Error(`Invoice template is missing "${k}"`);
      const sortOrder = z.coerce.number().int().parse(str(fd, "sortOrder") || "0");
      await prisma.invoiceTemplate.upsert({ where: { code }, create: { code, name, config: config as object, active, sortOrder }, update: { name, config: config as object, active, sortOrder } });
    }
    await audit(user, kind === "profile" ? "PROFILE_SAVED" : "TEMPLATE_SAVED", kind === "profile" ? "ExportProfile" : "InvoiceTemplate", code, config);
  }, { ok: "Configuration saved", to: to(kind === "profile" ? "profiles" : "templates") });
}
