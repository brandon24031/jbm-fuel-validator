/**
 * Stage 1 of the comparison: TMS fills <-> FMS/RPS pump transactions.
 * Pure and deterministic, no I/O. Every record ends up in exactly one link.
 *
 * Matching is per vehicle (registration letters and digits only), in passes:
 *   1. one TMS fill = one pump transaction, litres within the tolerance, same day, then up to N days apart
 *   2. one fill = 2..k transactions on the other side (split fills), totals within the tolerance
 *   3. same vehicle, same day, litres differ by more than the tolerance (shown side by side)
 *   4. what is left is a gap, classified by whether a record was expected at all
 * Subcontractor orders (TMS diesel order export) come first and are linked only by the transaction the TMS
 * recorded on the fill: never by vehicle, litres or date.
 * The TMS station is not used to match (drivers sometimes pick the wrong one); a station that does not
 * agree with the pump's site is flagged instead.
 */
import { Decimal, sum } from "@/lib/money";
import type { FuelTransaction, IsoDate } from "@/lib/domain/types";
import { regKey, type TmsRecord } from "@/lib/ingest/tms";

export type LinkStatus =
  /** Same vehicle, same day, litres within the tolerance */
  | "MATCHED"
  /** Same vehicle, litres within the tolerance, dates 1..window days apart */
  | "MATCHED_DATE"
  /** One fill on one side equals 2..k records on the other side (within the tolerance) */
  | "MATCHED_SPLIT"
  /** Same vehicle, same day, litres differ by more than the tolerance */
  | "LITRES_DIFFER"
  /** TMS fill at an FMS/RPS station, with no FMS/RPS record */
  | "NOT_IN_EXPORTS"
  /** TMS fill at a station FMS/RPS do not cover: no FMS/RPS record is expected */
  | "OTHER_STATION"
  /** FMS/RPS record for a vehicle the TMS tracks, with no TMS fill */
  | "NOT_IN_TMS"
  /** FMS/RPS record for a vehicle that never appears in the TMS (equipment, bowsers, subcontractors) */
  | "VEHICLE_NOT_IN_TMS"
  /** Subcontractor diesel order in the TMS with no fill recorded against it */
  | "ORDER_OPEN";

export const LINK_STATUSES: LinkStatus[] = ["MATCHED", "MATCHED_DATE", "MATCHED_SPLIT", "LITRES_DIFFER", "NOT_IN_EXPORTS", "OTHER_STATION", "NOT_IN_TMS", "VEHICLE_NOT_IN_TMS", "ORDER_OPEN"];
export const MATCHED_STATUSES = new Set<LinkStatus>(["MATCHED", "MATCHED_DATE", "MATCHED_SPLIT"]);
/** Gaps that need explaining (the two "expected" classes, OTHER_STATION and VEHICLE_NOT_IN_TMS, are not). */
export const GAP_STATUSES = new Set<LinkStatus>(["LITRES_DIFFER", "NOT_IN_EXPORTS", "NOT_IN_TMS"]);

export const LINK_LABEL: Record<LinkStatus, string> = {
  MATCHED: "Matched",
  MATCHED_DATE: "Matched, date differs",
  MATCHED_SPLIT: "Matched, split fill",
  LITRES_DIFFER: "Litres differ",
  NOT_IN_EXPORTS: "Missing in FMS/RPS",
  NOT_IN_TMS: "Missing in TMS",
  OTHER_STATION: "Station has no FMS/RPS export",
  VEHICLE_NOT_IN_TMS: "Vehicle not tracked in TMS",
  ORDER_OPEN: "Order not filled",
};

/** STATION_DIFFERS: TMS station is not the pump's site. STATION_UNKNOWN: the TMS has no real station ("Default
 * Station" or blank), so a fill with no pump record is a gap, never "station has no export". REG_DIFFERS: order linked
 * to a transaction for another registration. REF_CONFLICT: the transaction on an order matches several pump records,
 * or another order already has it. OPEN_ORDER_NEARBY: a pump record missing in the TMS and an unfilled order of the
 * same vehicle within the date window (probably the fill the TMS did not record against the order; never linked). */
export type LinkFlag = "STATION_DIFFERS" | "STATION_UNKNOWN" | "REG_DIFFERS" | "REF_CONFLICT" | "OPEN_ORDER_NEARBY";
export const LINK_FLAG_TEXT: Record<LinkFlag, string> = {
  STATION_DIFFERS: "station differs",
  STATION_UNKNOWN: "no station in TMS",
  REG_DIFFERS: "registration differs",
  REF_CONFLICT: "transaction ref ambiguous",
  OPEN_ORDER_NEARBY: "unfilled order, same vehicle",
};

/** Pump transaction number in a TMS order's transaction ref: "TXN-017165" (RPS) -> "017165", "2323811" (FMS) as is. */
export const refNumber = (ref: string): string => ref.trim().replace(/^TXN-/i, "");

export interface CompareSettings {
  /** Max |TMS litres - FMS/RPS litres| still counted as the same fill (TMS often rounds: 400 vs 400.27). */
  litreTolerance: Decimal;
  /** Max days between the TMS date and the pump date for a match (TMS office capture is often date-only). */
  dateWindowDays: number;
  /** Max records on one side making up a split fill (2..this). 1 disables split matching. */
  maxSplitParts: number;
  /** Fills of one vehicle at different places closer together than this many minutes are a check (0 = off). */
  placesApartMinutes?: number;
}

export interface Link {
  key: string;
  status: LinkStatus;
  tmsIds: string[];
  systemIds: string[];
  regKey: string;
  /** Earliest date of the link's records inside the period (the date it is reported on). */
  date: IsoDate;
  tmsLitres: Decimal;
  systemLitres: Decimal;
  /** FMS/RPS litres - TMS litres (only when both sides are present) */
  difference: Decimal | null;
  /** Largest number of days between a TMS date and an FMS/RPS date in the link */
  dayGap: number;
  flags: LinkFlag[];
}

export interface TmsMatchInput {
  period: { from: IsoDate; to: IsoDate };
  /** TMS fills; those outside the period (but within the date window of it) can only be partners. */
  tms: TmsRecord[];
  /** FMS/RPS transactions, same rule. */
  transactions: FuelTransaction[];
  /** Site of each transaction (null when its depot is not mapped). */
  siteOf: Map<string, string | null>;
  /** Upper-cased TMS station name -> the sites it is. */
  stationSites: Map<string, Set<string>>;
  /** regKeys of every vehicle the TMS has ever recorded (not only in this period). */
  tmsVehicles: Set<string>;
  settings: CompareSettings;
}

export interface TmsMatchResult {
  links: Link[];
  integrity: { ok: boolean; failures: string[] };
}

export const stationKey = (s: string) => s.toUpperCase().replace(/\s+/g, " ").trim();

/** TMS station values that say nothing about where the vehicle filled ("Default Station" is the TMS placeholder). */
export const UNKNOWN_STATIONS = new Set(["", "DEFAULT STATION"]);
export const isUnknownStation = (s: string) => UNKNOWN_STATIONS.has(stationKey(s));

const dayNo = (d: IsoDate) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const minutes = (ts: string) => Date.parse(`${ts}Z`) / 60_000;
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

interface Cand {
  t: TmsRecord[];
  s: FuelTransaction[];
  dd: number;
  diff: Decimal;
  timeGap: number;
  ids: string;
}

function makeCand(t: TmsRecord[], s: FuelTransaction[]): Cand {
  const tl = sum(t.map((x) => x.litres));
  const sl = sum(s.map((x) => x.litres));
  let dd = 0;
  let timeGap = 0;
  for (const a of t) for (const b of s) {
    dd = Math.max(dd, Math.abs(dayNo(a.date) - dayNo(b.businessDate)));
    if (a.hasTime) timeGap += Math.abs(minutes(a.dateTime) - minutes(b.timestamp));
  }
  return { t, s, dd, diff: sl.minus(tl).abs(), timeGap, ids: [...t.map((x) => x.id), "|", ...s.map((x) => x.id)].join(",") };
}

/** Best first: closest date, then closest litres, then closest time, then ids (total order => deterministic). */
function byQuality(a: Cand, b: Cand): number {
  return a.dd - b.dd || a.diff.cmp(b.diff) || a.timeGap - b.timeGap || cmpStr(a.ids, b.ids);
}
/** For split fills litres decide first (several small transactions can sit on the same day). */
function bySplitQuality(a: Cand, b: Cand): number {
  return a.diff.cmp(b.diff) || a.dd - b.dd || a.timeGap - b.timeGap || cmpStr(a.ids, b.ids);
}

function combinations<T>(items: T[], k: number): T[][] {
  const out: T[][] = [];
  const pick = (start: number, acc: T[]) => {
    if (acc.length === k) {
      out.push([...acc]);
      return;
    }
    for (let i = start; i < items.length; i++) {
      acc.push(items[i]!);
      pick(i + 1, acc);
      acc.pop();
    }
  };
  pick(0, []);
  return out;
}

/** Candidates searched per split (bounds the work: C(10,3) = 120 combinations per fill). */
const SPLIT_CANDIDATES = 10;

export function matchTms(input: TmsMatchInput): TmsMatchResult {
  const { period, settings } = input;
  const tol = settings.litreTolerance;
  const win = settings.dateWindowDays;
  const inPeriod = (d: IsoDate) => d >= period.from && d <= period.to;
  const lo = dayNo(period.from) - win;
  const hi = dayNo(period.to) + win;
  const near = (d: IsoDate) => dayNo(d) >= lo && dayNo(d) <= hi;

  // Fixed processing order: the result never depends on the order rows arrive in.
  const tms = input.tms.filter((t) => near(t.date)).sort((a, b) => cmpStr(a.date, b.date) || cmpStr(a.dateTime, b.dateTime) || cmpStr(a.id, b.id));
  const sys = input.transactions
    .filter((s) => near(s.businessDate))
    .sort((a, b) => cmpStr(a.businessDate, b.businessDate) || cmpStr(a.timestamp, b.timestamp) || cmpStr(a.id, b.id));

  const tmsByVeh = new Map<string, TmsRecord[]>();
  for (const t of tms) if (t.kind !== "SUBCONTRACTOR") tmsByVeh.set(t.regKey, [...(tmsByVeh.get(t.regKey) ?? []), t]);
  const sysByVeh = new Map<string, FuelTransaction[]>();
  for (const s of sys) {
    const k = regKey(s.registration);
    sysByVeh.set(k, [...(sysByVeh.get(k) ?? []), s]);
  }

  const usedT = new Set<string>();
  const usedS = new Set<string>();
  const links: Link[] = [];

  const sitesOfStation = (t: TmsRecord) => input.stationSites.get(stationKey(t.station));
  const addLink = (status: LinkStatus, t: TmsRecord[], s: FuelTransaction[], veh: string, extra: LinkFlag[] = []) => {
    for (const x of t) usedT.add(x.id);
    for (const x of s) usedS.add(x.id);
    const dates = [...t.map((x) => x.date), ...s.map((x) => x.businessDate)].filter(inPeriod).sort();
    if (dates.length === 0) return; // only records outside the period: reported with the neighbouring period
    const tl = sum(t.map((x) => x.litres));
    const sl = sum(s.map((x) => x.litres));
    const both = t.length > 0 && s.length > 0;
    const flags: LinkFlag[] = [...extra];
    if (both) {
      if (t.some((x) => x.kind === "FLEET" && isUnknownStation(x.station))) flags.push("STATION_UNKNOWN");
      const differs = t.some((x) => {
        if (isUnknownStation(x.station)) return false;
        const sites = sitesOfStation(x);
        return s.some((y) => {
          const site = input.siteOf.get(y.id) ?? null;
          return site !== null && !(sites?.has(site) ?? false);
        });
      });
      if (differs) flags.push("STATION_DIFFERS");
    }
    const c = makeCand(t, s);
    links.push({
      key: `${status}:${c.ids}`,
      status,
      tmsIds: t.map((x) => x.id),
      systemIds: s.map((x) => x.id),
      regKey: veh,
      date: dates[0]!,
      tmsLitres: tl,
      systemLitres: sl,
      difference: both ? sl.minus(tl) : null,
      dayGap: both ? c.dd : 0,
      flags,
    });
  };

  // Subcontractor orders: linked only through the transaction the TMS recorded on the fill. The referenced pump
  // record may sit outside the date window (the loader adds it), so look it up among all transactions given.
  const byNumber = new Map<string, FuelTransaction[]>();
  for (const s of input.transactions) byNumber.set(s.externalId, [...(byNumber.get(s.externalId) ?? []), s]);
  for (const t of tms) {
    if (t.kind !== "SUBCONTRACTOR") continue;
    const ref = t.order?.transactionRef ?? null;
    if (!ref) {
      if (inPeriod(t.date)) addLink("ORDER_OPEN", [t], [], t.regKey);
      else usedT.add(t.id);
      continue;
    }
    let cands = byNumber.get(refNumber(ref)) ?? [];
    // Same number in two exports: the ref's own format says which (TXN- = RPS).
    if (cands.length > 1) cands = cands.filter((x) => (/^TXN-/i.test(ref.trim()) ? x.profileCode === "RPS" : x.profileCode !== "RPS"));
    const s = cands.length === 1 && !usedS.has(cands[0]!.id) ? cands[0]! : null;
    if (!s) {
      const conflict = cands.length > 0;
      if (inPeriod(t.date)) addLink("NOT_IN_EXPORTS", [t], [], t.regKey, conflict ? ["REF_CONFLICT"] : []);
      else usedT.add(t.id);
      continue;
    }
    const c = makeCand([t], [s]);
    const status: LinkStatus = c.diff.gt(tol) ? "LITRES_DIFFER" : c.dd === 0 ? "MATCHED" : "MATCHED_DATE";
    addLink(status, [t], [s], t.regKey, regKey(s.registration) === t.regKey ? [] : ["REG_DIFFERS"]);
  }

  const vehicles = [...new Set([...tmsByVeh.keys(), ...sysByVeh.keys()])].sort();
  for (const veh of vehicles) {
    const T = tmsByVeh.get(veh) ?? [];
    const S = sysByVeh.get(veh) ?? [];
    const freeT = () => T.filter((x) => !usedT.has(x.id));
    const freeS = () => S.filter((x) => !usedS.has(x.id));

    if (T.length && S.length) {
      // Pass 1: one to one, litres within tolerance, closest date first.
      const pairs: Cand[] = [];
      for (const t of T) for (const s of S) {
        const c = makeCand([t], [s]);
        if (c.dd <= win && c.diff.lte(tol)) pairs.push(c);
      }
      pairs.sort(byQuality);
      for (const c of pairs) {
        if (usedT.has(c.t[0]!.id) || usedS.has(c.s[0]!.id)) continue;
        addLink(c.dd === 0 ? "MATCHED" : "MATCHED_DATE", c.t, c.s, veh);
      }

      // Pass 2: split fills (one TMS fill = several pump transactions, and the other way round).
      if (settings.maxSplitParts >= 2) {
        for (const t of freeT()) {
          const pool = freeS()
            .map((s) => ({ s, c: makeCand([t], [s]) }))
            .filter((x) => x.c.dd <= win)
            .sort((a, b) => byQuality(a.c, b.c))
            .slice(0, SPLIT_CANDIDATES)
            .map((x) => x.s)
            .sort((a, b) => cmpStr(a.id, b.id));
          let best: Cand | null = null;
          for (let k = 2; k <= settings.maxSplitParts && k <= pool.length; k++) {
            for (const combo of combinations(pool, k)) {
              const c = makeCand([t], combo);
              if (c.diff.lte(tol) && (!best || bySplitQuality(c, best) < 0)) best = c;
            }
          }
          if (best) addLink("MATCHED_SPLIT", best.t, best.s, veh);
        }
        for (const s of freeS()) {
          const pool = freeT()
            .map((t) => ({ t, c: makeCand([t], [s]) }))
            .filter((x) => x.c.dd <= win)
            .sort((a, b) => byQuality(a.c, b.c))
            .slice(0, SPLIT_CANDIDATES)
            .map((x) => x.t)
            .sort((a, b) => cmpStr(a.id, b.id));
          let best: Cand | null = null;
          for (let k = 2; k <= settings.maxSplitParts && k <= pool.length; k++) {
            for (const combo of combinations(pool, k)) {
              const c = makeCand(combo, [s]);
              if (c.diff.lte(tol) && (!best || bySplitQuality(c, best) < 0)) best = c;
            }
          }
          if (best) addLink("MATCHED_SPLIT", best.t, best.s, veh);
        }
      }

      // Pass 3: same vehicle, same day, litres differ. Pair the closest litres first.
      const rest: Cand[] = [];
      for (const t of freeT()) for (const s of freeS()) {
        const c = makeCand([t], [s]);
        if (c.dd === 0) rest.push(c);
      }
      rest.sort(byQuality);
      for (const c of rest) {
        if (usedT.has(c.t[0]!.id) || usedS.has(c.s[0]!.id)) continue;
        addLink("LITRES_DIFFER", c.t, c.s, veh);
      }
    }

    // Pass 4: gaps.
    for (const t of freeT()) {
      if (!inPeriod(t.date)) continue;
      if (sitesOfStation(t)?.size) addLink("NOT_IN_EXPORTS", [t], [], veh);
      else if (isUnknownStation(t.station)) addLink("NOT_IN_EXPORTS", [t], [], veh, ["STATION_UNKNOWN"]);
      else addLink("OTHER_STATION", [t], [], veh);
    }
    for (const s of freeS()) {
      if (!inPeriod(s.businessDate)) continue;
      addLink(input.tmsVehicles.has(veh) ? "NOT_IN_TMS" : "VEHICLE_NOT_IN_TMS", [], [s], veh);
    }
  }

  // Hint only (never a link): a pump record missing in the TMS next to an unfilled order of the same vehicle.
  const openByVeh = new Map<string, Link[]>();
  for (const l of links) if (l.status === "ORDER_OPEN") openByVeh.set(l.regKey, [...(openByVeh.get(l.regKey) ?? []), l]);
  for (const l of links) {
    if (l.status !== "NOT_IN_TMS") continue;
    const near = (openByVeh.get(l.regKey) ?? []).filter((o) => Math.abs(dayNo(o.date) - dayNo(l.date)) <= win);
    if (!near.length) continue;
    l.flags.push("OPEN_ORDER_NEARBY");
    for (const o of near) if (!o.flags.includes("OPEN_ORDER_NEARBY")) o.flags.push("OPEN_ORDER_NEARBY");
  }

  links.sort((a, b) => cmpStr(a.date, b.date) || cmpStr(a.regKey, b.regKey) || cmpStr(a.key, b.key));

  // Integrity: every record dated in the period is in exactly one link, and the litres tie.
  const failures: string[] = [];
  const seenT = new Map<string, number>();
  const seenS = new Map<string, number>();
  for (const l of links) {
    for (const id of l.tmsIds) seenT.set(id, (seenT.get(id) ?? 0) + 1);
    for (const id of l.systemIds) seenS.set(id, (seenS.get(id) ?? 0) + 1);
  }
  const tIn = tms.filter((t) => inPeriod(t.date));
  const sIn = sys.filter((s) => inPeriod(s.businessDate));
  const missT = tIn.filter((t) => !seenT.has(t.id)).length;
  const missS = sIn.filter((s) => !seenS.has(s.id)).length;
  const dupT = [...seenT.values()].filter((n) => n > 1).length;
  const dupS = [...seenS.values()].filter((n) => n > 1).length;
  if (missT) failures.push(`${missT} TMS fill(s) in the period are in no comparison line`);
  if (missS) failures.push(`${missS} FMS/RPS transaction(s) in the period are in no comparison line`);
  if (dupT) failures.push(`${dupT} TMS fill(s) are in more than one comparison line`);
  if (dupS) failures.push(`${dupS} FMS/RPS transaction(s) are in more than one comparison line`);
  const tById = new Map(tms.map((t) => [t.id, t]));
  const sById = new Map(input.transactions.map((s) => [s.id, s]));
  const linkT = sum(links.flatMap((l) => l.tmsIds).map((id) => tById.get(id)!).filter((t) => inPeriod(t.date)).map((t) => t.litres));
  const linkS = sum(links.flatMap((l) => l.systemIds).map((id) => sById.get(id)!).filter((s) => inPeriod(s.businessDate)).map((s) => s.litres));
  if (!linkT.eq(sum(tIn.map((t) => t.litres)))) failures.push("TMS litres in the comparison lines do not add up to the TMS litres in the period");
  if (!linkS.eq(sum(sIn.map((s) => s.litres)))) failures.push("FMS/RPS litres in the comparison lines do not add up to the FMS/RPS litres in the period");
  return { links, integrity: { ok: failures.length === 0, failures } };
}

