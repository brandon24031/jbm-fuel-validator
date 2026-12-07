/** Checks (src/lib/compare/checks.ts): fills that cannot be right as recorded. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/money";
import { importTmsCsv, regKey, type TmsRecord } from "@/lib/ingest/tms";
import { matchTms, stationKey, type CompareSettings } from "@/lib/compare/tmsMatch";
import { findChecks } from "@/lib/compare/checks";
import { compare } from "@/lib/compare/pipeline";
import { DEFAULT_SETTINGS, SEED_REFERENCE, SEED_TMS_STATIONS } from "@/lib/reference/seed";
import type { FuelTransaction } from "@/lib/domain/types";
import { HAS_SAMPLE, invoiceRange, loadSampleInvoices, loadSampleOrders, loadSampleTransactions, SAMPLE } from "./helpers";

const SETTINGS: CompareSettings = { litreTolerance: new Decimal(1), dateWindowDays: 1, maxSplitParts: 3 };
let seq = 0;
function tms(reg: string, ts: string | null, litres: string, station: string, extra: Partial<TmsRecord> = {}): TmsRecord {
  seq++;
  const date = (ts ?? extra.date ?? "2026-11-27").slice(0, 10);
  return {
    id: `t${seq}`, sourceFile: "tms.csv", sourceRow: seq, fleetNumber: "", registration: reg, regKey: regKey(reg), controller: "", driver: "", employeeNumber: "",
    date, dateTime: ts ?? `${date}T00:00:00`, hasTime: !!ts, station, litres: new Decimal(litres), previousOdometer: null, currentOdometer: null, fuelPrice: null, fuelCost: null,
    company: "", source: "Tablet", capturedAt: `${date}T12:00:00`, updatedAt: null, kind: "FLEET", order: null, ...extra,
  };
}
function pump(reg: string, ts: string, litres: string, depot: string): FuelTransaction {
  seq++;
  const l = new Decimal(litres);
  return {
    id: `s${seq}`, profileCode: "FMS", sourceFile: "fms.csv", sourceRow: seq, externalId: String(seq), businessDate: ts.slice(0, 10), timestamp: ts, altBusinessDate: null,
    depot, fleetGroup: "QUADS", registration: reg, vehicle: "", litres: l, unitPrice: new Decimal(30), amount: l.times(30), type: null,
  };
}
const STATIONS = new Map(Object.entries({ "JBM Kuruman [JBMK]": ["KURUMAN"], "JBM PE [JBMP]": ["MARKMAN", "PE_KATANGA"], "JBM Middelburg [JBMM]": ["MIDDELBURG"], "Markman Astron [MAS]": ["MARKMAN"] }).map(([k, v]) => [stationKey(k), new Set(v)]));
const SITE: Record<string, string> = { "JBM Kuruman": "KURUMAN", Middelburg: "MIDDELBURG", "Middelburg Truckstop": "MIDDELBURG", "Markman Ranger Road": "MARKMAN" };

function checks(t: TmsRecord[], s: FuelTransaction[], minutes = 60) {
  const period = { from: "2026-11-26", to: "2026-11-28" };
  const siteOf = new Map(s.map((x) => [x.id, SITE[x.depot] ?? null]));
  const { links } = matchTms({ period, tms: t, transactions: s, siteOf, stationSites: STATIONS, tmsVehicles: new Set(t.map((x) => x.regKey)), settings: SETTINGS });
  return findChecks({ period, tms: t, transactions: s, links, stationSites: STATIONS, siteOf, placesApartMinutes: minutes, litreTolerance: new Decimal(1) });
}

describe("checks", () => {
  it("TMS fills at three stations in four minutes: one check, with what the pump shows and which fills it does not have", () => {
    const t = [
      tms("DFW514NC", "2026-11-27T07:27:33", "137", "JBM PE [JBMP]"),
      tms("DFW514NC", "2026-11-27T07:28:47", "300", "JBM Kuruman [JBMK]"),
      tms("DFW514NC", "2026-11-27T07:29:48", "200", "JBM Middelburg [JBMM]"),
      tms("DFW514NC", "2026-11-27T07:31:47", "444", "JBM PE [JBMP]"),
    ];
    const s = [pump("DFW514NC", "2026-11-27T06:35:00", "444", "Markman Ranger Road")];
    const r = checks(t, s);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: "TMS_PLACES_APART", minutes: 4, places: ["JBM PE [JBMP]", "JBM Kuruman [JBMK]", "JBM Middelburg [JBMM]"], tmsIds: t.map((x) => x.id), contextIds: [s[0]!.id] });
    expect(r[0]!.unsupported.count).toBe(3);
    expect(r[0]!.unsupported.litres.toString()).toBe("637");
  });

  it("stations of the same site, fills further apart than the limit, date-only fills and blank stations are not checks", () => {
    expect(checks([tms("A1", "2026-11-27T07:00:00", "100", "JBM PE [JBMP]"), tms("A1", "2026-11-27T07:05:00", "200", "Markman Astron [MAS]")], [])).toEqual([]);
    expect(checks([tms("A2", "2026-11-27T07:00:00", "100", "JBM Kuruman [JBMK]"), tms("A2", "2026-11-27T08:30:00", "200", "JBM Middelburg [JBMM]")], [])).toEqual([]);
    expect(checks([tms("A3", null, "100", "JBM Kuruman [JBMK]"), tms("A3", null, "200", "JBM Middelburg [JBMM]")], [])).toEqual([]);
    expect(checks([tms("A4", "2026-11-27T07:00:00", "100", "JBM Kuruman [JBMK]"), tms("A4", "2026-11-27T07:05:00", "200", "")], [])).toEqual([]);
    expect(checks([tms("A5", "2026-11-27T07:00:00", "100", "JBM Kuruman [JBMK]"), tms("A5", "2026-11-27T07:05:00", "200", "JBM Middelburg [JBMM]")], [], 0)).toEqual([]);
  });

  it("the same fill twice is a check only when the pump does not have both", () => {
    const twice = [tms("B1", "2026-11-27T14:29:21", "526", "JBM PE [JBMP]"), tms("B1", "2026-11-27T14:29:58", "526", "JBM PE [JBMP]")];
    const r = checks(twice, [pump("B1", "2026-11-27T14:20:00", "526", "Markman Ranger Road")]);
    expect(r.map((x) => x.kind)).toEqual(["TMS_ENTERED_TWICE"]);
    expect(r[0]!.unsupported.count).toBe(1);
    const both = [tms("B2", "2026-11-27T06:14:43", "180", "JBM Middelburg [JBMM]"), tms("B2", "2026-11-27T06:15:44", "180", "JBM Middelburg [JBMM]")];
    expect(checks(both, [pump("B2", "2026-11-27T06:10:00", "180", "Middelburg"), pump("B2", "2026-11-27T06:12:00", "180", "Middelburg")])).toEqual([]);
    // a top-up (different litres) is not a check
    expect(checks([tms("B3", "2026-11-27T06:11:10", "350", "JBM Kuruman [JBMK]"), tms("B3", "2026-11-27T06:11:50", "78", "JBM Kuruman [JBMK]")], [])).toEqual([]);
  });

  it("pump fills at different sites minutes apart; FMS and RPS names of one site are the same place", () => {
    const r = checks([], [pump("C1", "2026-11-27T10:43:52", "130.01", "Middelburg"), pump("C1", "2026-11-27T11:29:18", "750", "Markman Ranger Road")]);
    expect(r.map((x) => [x.kind, x.minutes, x.places])).toEqual([["PUMP_PLACES_APART", 45, ["Middelburg", "Markman Ranger Road"]]]);
    expect(checks([], [pump("C2", "2026-11-27T10:00:00", "100", "Middelburg Truckstop"), pump("C2", "2026-11-27T10:20:00", "100", "Middelburg")])).toEqual([]);
  });

  it("odometer lower than the previous fill", () => {
    const o = (v: string) => ({ currentOdometer: new Decimal(v) });
    const r = checks([tms("D1", "2026-11-26T08:00:00", "100", "JBM Kuruman [JBMK]", o("535569")), tms("D1", "2026-11-27T08:00:00", "100", "JBM Kuruman [JBMK]", o("535567"))], []);
    expect(r.map((x) => [x.kind, x.date, x.odometers!.map(String)])).toEqual([["ODOMETER_DOWN", "2026-11-27", ["535569", "535567"]]]);
    // same day, one with a time and one without: the order is unknown
    expect(checks([tms("D2", "2026-11-27T08:00:00", "100", "JBM Kuruman [JBMK]", o("1000")), tms("D2", null, "100", "JBM Kuruman [JBMK]", o("900"))], [])).toEqual([]);
  });
});

const TMS_FILE = join(SAMPLE, "TMS", "DieselSummaryTMSv1.csv");
describe.skipIf(!HAS_SAMPLE || !existsSync(TMS_FILE))("golden: checks over November", () => {
  it("finds the hand-verified cases", async () => {
    const tmsRecords = [...importTmsCsv(readFileSync(TMS_FILE, "utf8"), "t").records, ...loadSampleOrders()];
    const invoices = await loadSampleInvoices();
    const c = compare({
      period: { from: "2026-11-01", to: "2026-11-30" }, tms: tmsRecords, transactions: loadSampleTransactions(), invoices, reference: SEED_REFERENCE, validation: DEFAULT_SETTINGS,
      compare: SETTINGS, tmsStations: Object.entries(SEED_TMS_STATIONS).map(([siteId, names]) => ({ siteId, names })), invoiceCoverage: invoiceRange(invoices),
      tmsVehicles: new Set(tmsRecords.filter((t) => t.kind === "FLEET").map((x) => x.regKey)),
    });
    expect(c.integrity.ok).toBe(true);
    expect(c.summary.checks).toEqual({ TMS_PLACES_APART: 21, PUMP_PLACES_APART: 1, TMS_ENTERED_TWICE: 2, ODOMETER_DOWN: 1 });
    // DFW514NC, 1 Nov: 4 TMS fills at 3 stations in 4 minutes; the pump has one fill (444 L, Markman Ranger Road 06:35)
    const d = c.checks.find((x) => x.regKey === "DFW514NC" && x.date === "2026-11-01")!;
    expect(d.places).toEqual(["JBM PE [JBMP]", "JBM Kuruman [JBMK]", "JBM Middelburg [JBMM]"]);
    expect(d.contextIds.map((id) => [c.txById.get(id)!.depot, c.txById.get(id)!.litres.toString()])).toEqual([["Markman Ranger Road", "444"]]);
    expect([d.unsupported.count, d.unsupported.litres.toString()]).toEqual([3, "637"]);
    // DFT329NC, 27 Nov: pumped at Middelburg 10:43, then at Markman Ranger Road 11:29
    expect(c.checks.find((x) => x.kind === "PUMP_PLACES_APART")).toMatchObject({ regKey: "DFT329NC", places: ["Middelburg", "Markman Ranger Road"] });
    for (const ch of c.checks) for (const id of [...ch.tmsIds, ...ch.systemIds]) expect(c.checkOf.get(id)).toBeDefined();
  });
});
