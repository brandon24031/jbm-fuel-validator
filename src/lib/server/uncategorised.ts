import "server-only";
import type { FuelTransaction } from "@/lib/domain/types";
import { categorize, UNCATEGORISED } from "@/lib/reconcile/categorize";
import { norm } from "@/lib/reconcile/resolve";
import { prisma } from "./db";
import { loadReferenceData } from "./reference";
import { txnToDomain } from "./convert";

/** Imported transactions no fuel-split rule covers, grouped by fleet group and vehicle (most first). */
export async function listUncategorised(): Promise<{ key: string; fleetGroup: string | null; vehicle: string; count: number; litres: string }[]> {
  const [ref, rows] = await Promise.all([loadReferenceData(), prisma.fuelTransaction.findMany({ include: { importFile: { select: { originalName: true } } } })]);
  const groups = new Map<string, FuelTransaction[]>();
  for (const t of rows.map(txnToDomain)) {
    if (categorize(t, ref).categoryId !== UNCATEGORISED) continue;
    const k = `${norm(t.fleetGroup ?? "")}|${norm(t.vehicle)}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  return [...groups.entries()]
    .map(([key, ts]) => ({ key, fleetGroup: ts[0]!.fleetGroup, vehicle: ts[0]!.vehicle, count: ts.length, litres: ts.reduce((a, t) => a.plus(t.litres), ts[0]!.litres.times(0)).toFixed(2) }))
    .sort((a, b) => b.count - a.count);
}
