/**
 * Idempotent seed: roles, first admin, settings defaults, export profiles,
 * invoice templates and the reference data derived from the sample files.
 * Safe to re-run: existing rows are left as they are (admins may have edited them).
 *
 *   npx tsx prisma/seed.ts
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { hash } from "@node-rs/argon2";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { SEED_ROLES } from "../src/lib/permissions";
import { SEED_REFERENCE } from "../src/lib/reference/seed";
import { DEFAULT_PROFILES } from "../src/lib/ingest/csv/profiles";
import { STANDARD_TAX_INVOICE } from "../src/lib/ingest/invoice/template";

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

async function main() {
  // Roles
  for (const r of SEED_ROLES) {
    await prisma.role.upsert({
      where: { name: r.name },
      create: { name: r.name, description: r.description, system: r.name === "Admin", permissions: r.permissions },
      update: r.name === "Admin" ? { permissions: r.permissions } : {},
    });
  }

  // First admin (only if no users exist)
  if ((await prisma.user.count()) === 0) {
    const admin = await prisma.role.findUniqueOrThrow({ where: { name: "Admin" } });
    const password = randomBytes(12).toString("base64url");
    await prisma.user.create({
      data: {
        username: "admin",
        displayName: "Administrator",
        passwordHash: await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 }),
        roleId: admin.id,
        mustChangePassword: true,
      },
    });
    const dir = process.env.SECRETS_DIR ?? "C:/FuelValidator/secrets";
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/app-initial-admin.txt`, `username=admin\npassword=${password}\n(change on first login, then delete this file)\n`);
    console.log(`Created user "admin". Initial password written to ${dir}/app-initial-admin.txt`);
  }

  // Reference data (create-only)
  const ref = SEED_REFERENCE;
  for (const s of ref.suppliers) {
    await prisma.supplier.upsert({
      where: { id: s.id },
      create: { id: s.id, name: s.name, nameAliases: s.nameAliases, vatNumbers: s.vatNumbers, amountDecimals: s.amountDecimals ?? null },
      update: {},
    });
  }
  for (const s of ref.sites) {
    await prisma.site.upsert({
      where: { id: s.id },
      create: { id: s.id, supplierId: s.supplierId, name: s.name, invoiceReferenceTokens: s.invoiceReferenceTokens, invoiceDescriptionTokens: s.invoiceDescriptionTokens },
      update: {},
    });
  }
  for (const a of ref.accounts) {
    await prisma.fleetAccount.upsert({
      where: { id: a.id },
      create: { id: a.id, code: a.code, name: a.name, invoiceCustomerAliases: a.invoiceCustomerAliases },
      update: {},
    });
  }
  for (const r of ref.mappingRules) {
    await prisma.mappingRule.upsert({
      where: { id: r.id },
      create: { id: r.id, profileCode: r.profileCode, depotValue: r.depotValue, fleetGroup: r.fleetGroup, siteId: r.siteId, accountId: r.accountId, exclude: r.exclude, excludeReason: r.excludeReason ?? null },
      update: {},
    });
  }
  if ((await prisma.contractPrice.count()) === 0) {
    await prisma.contractPrice.createMany({
      data: ref.contractPrices.map((c) => ({ siteId: c.siteId, accountId: c.accountId, price: c.price.toFixed(), effectiveFrom: c.effectiveFrom, effectiveTo: c.effectiveTo })),
    });
  }
  for (const [i, c] of ref.categories.entries()) {
    await prisma.fuelCategory.upsert({ where: { id: c.id }, create: { id: c.id, name: c.name, sortOrder: i }, update: {} });
  }
  if ((await prisma.categoryRule.count()) === 0) {
    await prisma.categoryRule.createMany({
      data: ref.categoryRules.map((r, i) => ({ id: r.id, sortOrder: i, field: r.field, operator: r.operator, value: r.value, categoryId: r.categoryId })),
    });
  }
  await prisma.setting.upsert({ where: { key: "fuelSplit" }, create: { key: "fuelSplit", value: { defaultCategoryId: ref.defaultCategoryId } }, update: {} });

  for (const p of DEFAULT_PROFILES) {
    await prisma.exportProfile.upsert({ where: { code: p.code }, create: { code: p.code, name: p.name, config: p as object }, update: {} });
  }
  await prisma.invoiceTemplate.upsert({
    where: { code: STANDARD_TAX_INVOICE.code },
    create: { code: STANDARD_TAX_INVOICE.code, name: STANDARD_TAX_INVOICE.name, config: STANDARD_TAX_INVOICE as object, sortOrder: 0 },
    update: {},
  });
  console.log("Seed complete.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
