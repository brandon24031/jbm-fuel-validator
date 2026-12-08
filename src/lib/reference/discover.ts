/**
 * Every FMS/RPS depot and every TMS station that appears in imported data must belong to a site, so no fill is ever
 * left out. When one appears that no site covers yet, a site is created for it automatically ("needs set-up"):
 * its fills are compared from then on, and an administrator completes the details (supplier, invoice labels,
 * contract prices) or merges it into an existing site under Reference data -> Sites.
 *
 * Ids are derived from the depot/station, so discovering the same one twice (two imports at once) creates one site.
 * The same rule is applied in SQL by the migration that introduced it: keep the two in step.
 */
import { createHash } from "node:crypto";

/** Placeholder supplier of a discovered site: no VAT number or name, so no invoice is ever matched to it. */
export const UNASSIGNED_SUPPLIER_ID = "UNASSIGNED";
export const UNASSIGNED_SUPPLIER_NAME = "Not set yet (new site)";

/** Same normalisation as depot mapping (resolve.ts) and TMS station names (tmsMatch.ts). */
export const discoveryKey = (s: string) => s.toUpperCase().replace(/\s+/g, " ").trim();
const md5 = (s: string) => createHash("md5").update(s, "utf8").digest("hex").slice(0, 12);

export interface SiteToCreate {
  id: string;
  name: string;
  discoveredFrom: string;
  tmsStationNames: string[];
  /** For a depot: the mapping rule that sends its transactions to the new site. */
  mappingRule: { id: string; profileCode: string; depotValue: string } | null;
}

export interface DiscoveryInput {
  /** Distinct depots in stored FMS/RPS transactions. */
  depots: { profileCode: string; depot: string }[];
  /** Distinct stations in stored TMS fills. */
  stations: string[];
  /** Existing mapping rules (any rule for the depot, including an exclusion, means it is already handled). */
  rules: { profileCode: string; depotValue: string }[];
  /** TMS station names of existing sites (active or not). */
  siteStations: string[];
}

export function sitesToDiscover(input: DiscoveryInput): SiteToCreate[] {
  const out: SiteToCreate[] = [];
  const mapped = new Set(input.rules.map((r) => `${r.profileCode}|${discoveryKey(r.depotValue)}`));
  const depots = new Map<string, { profileCode: string; depot: string }>();
  for (const d of input.depots) {
    const k = `${d.profileCode}|${discoveryKey(d.depot)}`;
    if (discoveryKey(d.depot) && !mapped.has(k) && !depots.has(k)) depots.set(k, { profileCode: d.profileCode, depot: d.depot.trim() });
  }
  for (const [k, d] of [...depots].sort(([a], [b]) => a.localeCompare(b))) {
    const h = md5(k);
    out.push({
      id: `NEW_${h}`,
      name: d.depot,
      discoveredFrom: `${d.profileCode} depot "${d.depot}"`,
      tmsStationNames: [],
      mappingRule: { id: `NEWMAP_${h}`, profileCode: d.profileCode, depotValue: d.depot },
    });
  }
  const known = new Set(input.siteStations.map(discoveryKey));
  const stations = new Map<string, string>();
  for (const s of input.stations) {
    const k = discoveryKey(s);
    // "Default Station" is the TMS placeholder for "not picked": no place, so no site (see UNKNOWN_STATIONS in tmsMatch.ts).
    if (k && k !== "DEFAULT STATION" && !known.has(k) && !stations.has(k)) stations.set(k, s.trim());
  }
  for (const [k, s] of [...stations].sort(([a], [b]) => a.localeCompare(b))) {
    out.push({ id: `NEW_${md5(`TMS|${k}`)}`, name: s, discoveredFrom: `TMS station "${s}"`, tmsStationNames: [s], mappingRule: null });
  }
  return out;
}
