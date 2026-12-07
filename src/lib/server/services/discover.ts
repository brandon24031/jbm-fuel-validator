import "server-only";
import { UNASSIGNED_SUPPLIER_ID, UNASSIGNED_SUPPLIER_NAME, sitesToDiscover, type SiteToCreate } from "@/lib/reference/discover";
import { prisma } from "../db";
import { audit, type Actor } from "../audit";

/**
 * Create a site for every depot / TMS station in the stored data that no site covers yet. Runs after every import.
 * Returns the sites it created.
 */
export async function discoverSites(actor: Actor): Promise<SiteToCreate[]> {
  const [depots, stations, rules, sites] = await Promise.all([
    prisma.fuelTransaction.groupBy({ by: ["profileCode", "depot"] }),
    prisma.tmsRecord.groupBy({ by: ["station"] }),
    prisma.mappingRule.findMany({ select: { profileCode: true, depotValue: true } }),
    prisma.site.findMany({ select: { tmsStationNames: true } }),
  ]);
  const todo = sitesToDiscover({ depots, stations: stations.map((s) => s.station), rules, siteStations: sites.flatMap((s) => s.tmsStationNames) });
  if (!todo.length) return [];
  await prisma.$transaction(async (tx) => {
    await tx.supplier.upsert({ where: { id: UNASSIGNED_SUPPLIER_ID }, create: { id: UNASSIGNED_SUPPLIER_ID, name: UNASSIGNED_SUPPLIER_NAME, nameAliases: [], vatNumbers: [] }, update: {} });
    await tx.site.createMany({
      data: todo.map((s) => ({
        id: s.id,
        supplierId: UNASSIGNED_SUPPLIER_ID,
        name: s.name,
        invoiceReferenceTokens: [],
        invoiceDescriptionTokens: [],
        tmsStationNames: s.tmsStationNames,
        needsSetup: true,
        discoveredFrom: s.discoveredFrom,
      })),
      skipDuplicates: true,
    });
    const rules = todo.flatMap((s) => (s.mappingRule ? [{ ...s.mappingRule, siteId: s.id, fleetGroup: null, accountId: null, exclude: false }] : []));
    if (rules.length) await tx.mappingRule.createMany({ data: rules, skipDuplicates: true });
  });
  for (const s of todo) await audit(actor, "SITE_DISCOVERED", "Site", s.id, { name: s.name, discoveredFrom: s.discoveredFrom });
  return todo;
}

export const discoveredMessage = (s: SiteToCreate) =>
  `New site created for ${s.discoveredFrom}: its fills are compared from now on. Complete its details (supplier, invoice labels, contract prices) or merge it into an existing site under Reference data → Sites.`;
