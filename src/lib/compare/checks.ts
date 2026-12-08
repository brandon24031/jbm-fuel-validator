/**
 * Checks: fills that cannot be right as recorded, whatever the comparison says. Pure, no I/O.
 *
 *   TMS_PLACES_APART   the TMS has the vehicle filling at different places minutes apart (it cannot drive between
 *                      them that fast: a wrong station picked, or fills captured that did not happen)
 *   PUMP_PLACES_APART  the same on the pump records (FMS / RPS): wrong registration or card used elsewhere
 *   TMS_ENTERED_TWICE  the TMS has the same fill (vehicle, station, litres) twice minutes apart, and the pump does not
 *                      have both
 *   ODOMETER_DOWN      a TMS fill's odometer is lower than the vehicle's previous fill
 *
 * "Different places" = TMS stations / pump depots whose sites do not overlap (a station or depot with no site
 * counts as its own place). Fills recorded without a time (TMS office capture) are not used for the time checks.
 * Each check carries what the other side shows for that vehicle around that time, so the clerk sees at once which
 * records are real.
 */
import { Decimal, sum, ZERO } from "@/lib/money";
import type { FuelTransaction, IsoDate } from "@/lib/domain/types";
import { regKey, type TmsRecord } from "@/lib/ingest/tms";
import { isUnknownStation, stationKey, type Link } from "./tmsMatch";

export type CheckKind = "TMS_PLACES_APART" | "PUMP_PLACES_APART" | "TMS_ENTERED_TWICE" | "ODOMETER_DOWN";
export const CHECK_KINDS: CheckKind[] = ["TMS_PLACES_APART", "PUMP_PLACES_APART", "TMS_ENTERED_TWICE", "ODOMETER_DOWN"];
export const CHECK_LABEL: Record<CheckKind, string> = {
  TMS_PLACES_APART: "TMS: stations minutes apart",
  PUMP_PLACES_APART: "Pump: depots minutes apart",
  TMS_ENTERED_TWICE: "TMS: same fill twice",
  ODOMETER_DOWN: "TMS: odometer went down",
};

export interface Check {
  id: string;
  kind: CheckKind;
  regKey: string;
  registration: string;
  date: IsoDate;
  /** First and last timestamp of the records involved */
  from: string;
  to: string;
  minutes: number;
  /** Distinct places in the order visited (TMS station or pump depot names) */
  places: string[];
  tmsIds: string[];
  systemIds: string[];
  /** Records of the other side for the same vehicle within CONTEXT_HOURS: pump records for a TMS check, TMS fills
   * for a pump check */
  contextIds: string[];
  /** Odometer readings of an ODOMETER_DOWN check (previous, this fill) */
  odometers?: [Decimal, Decimal];
  /** TMS fills of the check with no pump record (comparison result "Missing in FMS/RPS") */
  unsupported: { count: number; litres: Decimal };
}

export interface ChecksInput {
  period: { from: IsoDate; to: IsoDate };
  tms: TmsRecord[];
  transactions: FuelTransaction[];
  links: Link[];
  /** stationKey -> site ids */
  stationSites: Map<string, Set<string>>;
  /** transaction id -> site id (null = depot not mapped) */
  siteOf: Map<string, string | null>;
  /** Fills at different places closer together than this are a check; 0 = off */
  placesApartMinutes: number;
  litreTolerance: Decimal;
}

export const CONTEXT_HOURS = 6;
const mins = (ts: string) => Date.parse(`${ts}Z`) / 60_000;

interface Rec {
  id: string;
  ts: string;
  date: IsoDate;
  place: string;
  sites: Set<string>;
}

/** Two places are different when neither shares a site with the other (unmapped = its own name only). A blank
 * station or depot is unknown, never different. */
const differ = (a: Rec, b: Rec) => !!a.place && !!b.place && (a.sites.size && b.sites.size ? ![...a.sites].some((s) => b.sites.has(s)) : a.place.toUpperCase() !== b.place.toUpperCase());

/** Maximal runs of a vehicle's records (sorted by time) in which each record is within `limit` minutes of the last. */
function runs<T extends Rec>(recs: T[], limit: number): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  for (const r of recs) {
    if (cur.length && mins(r.ts) - mins(cur.at(-1)!.ts) > limit) {
      out.push(cur);
      cur = [];
    }
    cur.push(r);
  }
  if (cur.length) out.push(cur);
  return out;
}

const groupBy = <T>(xs: T[], k: (x: T) => string) => {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const key = k(x);
    if (!key) continue;
    if (!m.has(key)) m.set(key, []);
    m.get(key)!.push(x);
  }
  return m;
};

export function findChecks(input: ChecksInput): Check[] {
  const { period } = input;
  const inPeriod = (d: IsoDate) => d >= period.from && d <= period.to;
  const statusOfTms = new Map<string, Link["status"]>();
  for (const l of input.links) for (const id of l.tmsIds) statusOfTms.set(id, l.status);
  const tmsById = new Map(input.tms.map((t) => [t.id, t]));
  const txByReg = groupBy(input.transactions, (t) => regKey(t.registration));
  const tmsByReg = groupBy(input.tms, (t) => t.regKey);
  const limit = input.placesApartMinutes;
  const out: Check[] = [];

  const unsupported = (ids: string[]) => {
    const miss = ids.filter((id) => statusOfTms.get(id) === "NOT_IN_EXPORTS");
    return { count: miss.length, litres: sum(miss.map((id) => tmsById.get(id)!.litres)) };
  };
  const near = <T>(xs: T[] | undefined, ts: (x: T) => string, from: string, to: string) =>
    (xs ?? []).filter((x) => mins(ts(x)) >= mins(from) - CONTEXT_HOURS * 60 && mins(ts(x)) <= mins(to) + CONTEXT_HOURS * 60).sort((a, b) => ts(a).localeCompare(ts(b)));
  const placesOf = (rs: Rec[]) => {
    const seen: string[] = [];
    for (const r of rs) if (r.place && !seen.includes(r.place)) seen.push(r.place);
    return seen;
  };
  const make = (kind: CheckKind, reg: string, registration: string, rs: Rec[], side: "tms" | "system"): Check => {
    const ids = rs.map((r) => r.id);
    const from = rs[0]!.ts;
    const to = rs.at(-1)!.ts;
    return {
      id: `${kind}:${ids[0]}`,
      kind,
      regKey: reg,
      registration,
      date: rs[0]!.date,
      from,
      to,
      minutes: Math.round(mins(to) - mins(from)),
      places: placesOf(rs),
      tmsIds: side === "tms" ? ids : [],
      systemIds: side === "system" ? ids : [],
      contextIds: side === "tms" ? near(txByReg.get(reg), (t) => t.timestamp, from, to).map((t) => t.id) : near(tmsByReg.get(reg)?.filter((t) => t.hasTime), (t) => t.dateTime, from, to).map((t) => t.id),
      unsupported: side === "tms" ? unsupported(ids) : { count: 0, litres: ZERO },
    };
  };

  /* ---------------- TMS ---------------- */
  for (const [reg, all] of tmsByReg) {
    const timed = all
      .filter((t) => t.kind === "FLEET" && t.hasTime && t.litres.gt(ZERO))
      .sort((a, b) => a.dateTime.localeCompare(b.dateTime) || a.sourceRow - b.sourceRow)
      .map((t) => ({ id: t.id, ts: t.dateTime, date: t.date, place: isUnknownStation(t.station) ? "" : t.station.trim(), sites: input.stationSites.get(stationKey(t.station)) ?? new Set<string>(), t }));
    if (limit > 0) {
      for (const run of runs(timed, limit)) {
        if (!inPeriod(run[0]!.date) || run.length < 2) continue;
        const apart = run.some((a, i) => run.slice(i + 1).some((b) => differ(a, b)));
        if (apart) {
          out.push(make("TMS_PLACES_APART", reg, run[0]!.t.registration, run, "tms"));
          continue;
        }
        // Same place: the same litres twice is the same fill entered twice (a top-up has different litres), unless
        // the pump has both fills too.
        for (let i = 1; i < run.length; i++) {
          const a = run[i - 1]!;
          const b = run[i]!;
          if (stationKey(a.t.station) !== stationKey(b.t.station) || a.t.litres.minus(b.t.litres).abs().gt(input.litreTolerance)) continue;
          const ch = make("TMS_ENTERED_TWICE", reg, a.t.registration, [a, b], "tms");
          if (ch.unsupported.count > 0) out.push(ch);
        }
      }
    }
    // Odometer: in time order (date-only fills by capture order), a reading lower than the previous one.
    const odo = all
      .filter((t) => t.kind === "FLEET" && t.currentOdometer?.gt(ZERO))
      .sort((a, b) => a.dateTime.localeCompare(b.dateTime) || a.capturedAt.localeCompare(b.capturedAt) || a.sourceRow - b.sourceRow);
    for (let i = 1; i < odo.length; i++) {
      const p = odo[i - 1]!;
      const c = odo[i]!;
      if (!inPeriod(c.date) || !c.currentOdometer!.lt(p.currentOdometer!)) continue;
      if (p.date === c.date && p.hasTime !== c.hasTime) continue; // order within the day unknown
      const rs = [p, c].map((t) => ({ id: t.id, ts: t.dateTime, date: t.date, place: t.station.trim(), sites: new Set<string>() }));
      out.push({ ...make("ODOMETER_DOWN", reg, c.registration, rs, "tms"), date: c.date, id: `ODOMETER_DOWN:${c.id}`, odometers: [p.currentOdometer!, c.currentOdometer!] });
    }
  }

  /* ---------------- Pump ---------------- */
  if (limit > 0) {
    for (const [reg, all] of txByReg) {
      const recs = [...all]
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))
        .map((t) => {
          const site = input.siteOf.get(t.id) ?? null;
          return { id: t.id, ts: t.timestamp, date: t.businessDate, place: t.depot, sites: site ? new Set([site]) : new Set<string>(), t };
        });
      for (const run of runs(recs, limit)) {
        if (!inPeriod(run[0]!.date) || run.length < 2) continue;
        if (run.some((a, i) => run.slice(i + 1).some((b) => differ(a, b)))) out.push(make("PUMP_PLACES_APART", reg, run[0]!.t.registration, run, "system"));
      }
    }
  }

  return out.sort((a, b) => a.from.localeCompare(b.from) || a.regKey.localeCompare(b.regKey) || a.kind.localeCompare(b.kind));
}
