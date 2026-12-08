/**
 * TMS -> FMS/RPS -> invoice comparison.
 * Unit tests on small hand-made cases, then a golden run on the real sample exports (skipped without them).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Decimal, sum } from "@/lib/money";
import { importTmsCsv, looksLikeTms, regKey, type TmsRecord } from "@/lib/ingest/tms";
import { matchTms, stationKey, type CompareSettings, type LinkStatus, type TmsMatchInput } from "@/lib/compare/tmsMatch";
import { compare } from "@/lib/compare/pipeline";
import { DEFAULT_SETTINGS, SEED_REFERENCE, SEED_TMS_STATIONS } from "@/lib/reference/seed";
import type { FuelTransaction, Invoice } from "@/lib/domain/types";
import { HAS_SAMPLE, invoiceRange, loadSampleInvoices, loadSampleTransactions, SAMPLE } from "./helpers";

const SETTINGS: CompareSettings = { litreTolerance: new Decimal(1), dateWindowDays: 1, maxSplitParts: 3 };

let seq = 0;
function tms(reg: string, date: string, litres: string, station = "JBM Kuruman [JBMK]", time?: string): TmsRecord {
  seq++;
  return {
    id: `t${String(seq).padStart(4, "0")}`, sourceFile: "tms.csv", sourceRow: seq, fleetNumber: `AF - ${reg}`, registration: reg, regKey: regKey(reg),
    controller: "", driver: "", employeeNumber: "", date, dateTime: `${date}T${time ?? "00:00:00"}`, hasTime: !!time, station, litres: new Decimal(litres),
    previousOdometer: null, currentOdometer: null, fuelPrice: null, fuelCost: null, company: "", source: "TMS", capturedAt: `${date}T12:00:00`, updatedAt: null, kind: "FLEET", order: null,
  };
}
function pump(reg: string, date: string, litres: string, time = "10:00:00", depot = "JBM Kuruman"): FuelTransaction {
  seq++;
  const l = new Decimal(litres);
  return {
    id: `s${String(seq).padStart(4, "0")}`, profileCode: "FMS", sourceFile: "fms.csv", sourceRow: seq, externalId: String(seq), businessDate: date, timestamp: `${date}T${time}`, altBusinessDate: null,
    depot, fleetGroup: "QUADS", registration: reg, vehicle: "AUTOFORCE QUADS", litres: l, unitPrice: new Decimal("30.97"), amount: l.times("30.97").toDecimalPlaces(2), type: null,
  };
}

const STATIONS = new Map(Object.entries({ "JBM Kuruman [JBMK]": ["KURUMAN"], "JBM PE [JBMP]": ["MARKMAN", "PE_KATANGA"], "JBM Middelburg [JBMM]": ["MIDDELBURG"] }).map(([k, v]) => [stationKey(k), new Set(v)]));

function run(t: TmsRecord[], s: FuelTransaction[], extra: Partial<TmsMatchInput> = {}) {
  return matchTms({
    period: { from: "2026-11-26", to: "2026-11-28" },
    tms: t,
    transactions: s,
    siteOf: new Map(s.map((x) => [x.id, x.depot === "JBM Kuruman" ? "KURUMAN" : x.depot === "Middelburg" ? "MIDDELBURG" : null])),
    stationSites: STATIONS,
    tmsVehicles: new Set(t.map((x) => x.regKey)),
    settings: SETTINGS,
    ...extra,
  });
}
const statuses = (r: ReturnType<typeof run>) => r.links.map((l) => l.status).sort();

describe("TMS export parsing", () => {
  const header = `"Fleet #","Fleet Registration","Controller","Driver","Employee Number","Date","Station","Litres","Previous Odometer","Current Odometer","Diesel Km","Km/Lt","Fuel Price","Fuel Cost","Company","Source","Captured Date/Time","Updated Date/Time"`;
  it("is recognised by its header and reads a row exactly", () => {
    const text = `﻿${header}\n"AF 1 - DGY 675-NC","dgy 675-nc","Green","Driver","","2026-11-26 00:00:00","JBM Kuruman [JBMK]","250.01","100","200","100","0.4","30","7500.299999999999","Long Haul","TMS","2026-11-27 08:00:00",""\n`;
    expect(looksLikeTms(text)).toBe(true);
    const r = importTmsCsv(text, "x.csv");
    expect(r.ok).toBe(true);
    const t = r.records[0]!;
    expect(t.regKey).toBe("DGY675NC");
    expect(t.date).toBe("2026-11-26");
    expect(t.hasTime).toBe(false);
    expect(t.litres.toFixed()).toBe("250.01");
    expect(t.fuelCost!.toFixed()).toBe("7500.3");
    expect([r.from, r.to]).toEqual(["2026-11-26", "2026-11-26"]);
  });
  it("rejects the whole file on a bad row and an export without rows", () => {
    const bad = importTmsCsv(`${header}\n"a","REG1","","","","26/11/2026","S","10","","","","","","","","TMS","2026-11-27 08:00:00",""\n`, "x.csv");
    expect(bad.ok).toBe(false);
    expect(bad.issues[0]!.code).toBe("ROW_INVALID");
    expect(importTmsCsv(header, "x.csv").ok).toBe(false);
  });
  it("is not confused with an FMS export", () => {
    expect(looksLikeTms("Date,Time,Depot,Trans Id,P/Orderno,DelNoteNo,Reg No,Vehicle,Litres Dispensed\n")).toBe(false);
  });
});

describe("TMS against FMS/RPS matching", () => {
  it("matches rounded TMS litres within the tolerance, same day first", () => {
    const r = run([tms("DGY675NC", "2026-11-27", "400")], [pump("DGY675NC", "2026-11-26", "400.1"), pump("DGY675NC", "2026-11-27", "400.27")]);
    const m = r.links.find((l) => l.status === "MATCHED")!;
    expect(m.difference!.toFixed()).toBe("0.27");
    expect(statuses(r)).toEqual(["MATCHED", "NOT_IN_TMS"]);
    expect(r.integrity.ok).toBe(true);
  });
  it("matches a date-only TMS fill captured a day late", () => {
    const r = run([tms("A1", "2026-11-27", "300")], [pump("A1", "2026-11-26", "300.3", "22:49:00")]);
    expect(statuses(r)).toEqual(["MATCHED_DATE"]);
    expect(r.links[0]!.dayGap).toBe(1);
  });
  it("matches a fill pumped as two transactions on the total", () => {
    const r = run([tms("DGY267NC", "2026-11-27", "250")], [pump("DGY267NC", "2026-11-27", "155.3", "13:26:00"), pump("DGY267NC", "2026-11-27", "94.77", "13:31:00")]);
    expect(statuses(r)).toEqual(["MATCHED_SPLIT"]);
    expect(r.links[0]!.systemLitres.toFixed()).toBe("250.07");
  });
  it("shows litres that differ side by side, but only on the same day", () => {
    const r = run([tms("B2", "2026-11-27", "200"), tms("B2", "2026-11-28", "500")], [pump("B2", "2026-11-27", "150"), pump("B2", "2026-11-26", "100")]);
    expect(statuses(r)).toEqual(["LITRES_DIFFER", "NOT_IN_EXPORTS", "NOT_IN_TMS"]);
    expect(r.links.find((l) => l.status === "LITRES_DIFFER")!.difference!.toFixed()).toBe("-50");
  });
  it("separates expected gaps (other stations, untracked vehicles) from real ones", () => {
    const r = run([tms("C3", "2026-11-27", "100", "Izusa Depo"), tms("C3", "2026-11-27", "120")], [pump("LOADER04", "2026-11-27", "194.47"), pump("C3", "2026-11-28", "60")]);
    // C3's 60 L on the 28th differs from the Kuruman fill by more than the tolerance and is a day away: not paired, two gaps.
    expect(statuses(r)).toEqual(["NOT_IN_EXPORTS", "NOT_IN_TMS", "OTHER_STATION", "VEHICLE_NOT_IN_TMS"]);
  });
  it("flags a matched fill whose TMS station is not the pump's site", () => {
    const r = run([tms("D4", "2026-11-27", "800", "JBM Middelburg [JBMM]")], [pump("D4", "2026-11-27", "800.3")]);
    expect(r.links[0]!.status).toBe("MATCHED");
    expect(r.links[0]!.flags).toEqual(["STATION_DIFFERS"]);
  });
  it("a fill with no real station in the TMS (\"Default Station\", blank) and no pump record is a gap, never 'other station'", () => {
    const r = run([tms("H8", "2026-11-27", "300", "Default Station"), tms("H8", "2026-11-27", "120", " "), tms("H8", "2026-11-28", "250", "Default Station")], [pump("H8", "2026-11-28", "250.2", "10:00:00", "Middelburg")]);
    expect(r.links.map((l) => [l.status, l.flags.join()]).sort()).toEqual([["MATCHED", "STATION_UNKNOWN"], ["NOT_IN_EXPORTS", "STATION_UNKNOWN"], ["NOT_IN_EXPORTS", "STATION_UNKNOWN"]]);
  });
  it("lets records just outside the period partner ones inside it, but never reports outside records alone", () => {
    const r = run([tms("E5", "2026-11-28", "300"), tms("E5", "2026-11-30", "50")], [pump("E5", "2026-11-29", "300.2"), pump("E5", "2026-11-25", "70")]);
    expect(statuses(r)).toEqual(["MATCHED_DATE"]);
    expect(r.integrity.ok).toBe(true);
  });
  it("gives the same result whatever order the rows arrive in", () => {
    const t = [tms("F6", "2026-11-27", "400"), tms("F6", "2026-11-27", "400"), tms("F6", "2026-11-28", "250"), tms("G7", "2026-11-26", "100")];
    const s = [pump("F6", "2026-11-27", "400.2", "08:00:00"), pump("F6", "2026-11-27", "400.3", "18:00:00"), pump("F6", "2026-11-28", "150"), pump("F6", "2026-11-28", "100.2"), pump("G7", "2026-11-26", "100")];
    const a = run(t, s);
    const b = run([...t].reverse(), [...s].reverse());
    expect(b.links.map((l) => l.key)).toEqual(a.links.map((l) => l.key));
  });
});

/* ------------------------------------------------------------------ */

const TMS_DIR = join(SAMPLE, "TMS");
const HAS_TMS = HAS_SAMPLE && existsSync(TMS_DIR) && readdirSync(TMS_DIR).some((f) => f.endsWith(".csv"));

describe.skipIf(!HAS_TMS)("golden: sample TMS against the November exports and invoices", () => {
  let tmsRecords: TmsRecord[];
  let txns: FuelTransaction[];
  let invoices: Invoice[];
  beforeAll(async () => {
    const f = readdirSync(TMS_DIR).filter((x) => x.endsWith(".csv")).sort().at(-1)!;
    const r = importTmsCsv(readFileSync(join(TMS_DIR, f), "utf8"), f);
    expect(r.ok, JSON.stringify(r.issues.slice(0, 5))).toBe(true);
    tmsRecords = r.records;
    txns = loadSampleTransactions();
    invoices = await loadSampleInvoices();
  });
  const runAll = (t = tmsRecords, s = txns, period = { from: "2026-11-26", to: "2026-11-30" }) =>
    compare({
      period,
      tms: t,
      transactions: s,
      invoices,
      reference: SEED_REFERENCE,
      validation: DEFAULT_SETTINGS,
      compare: SETTINGS,
      tmsStations: Object.entries(SEED_TMS_STATIONS).map(([siteId, names]) => ({ siteId, names })),
      invoiceCoverage: invoiceRange(invoices), tmsVehicles: new Set(tmsRecords.map((x) => x.regKey)),
    });

  it("accounts for every record once, ties every total, and is order-independent", () => {
    const c = runAll();
    expect(c.integrity).toEqual({ ok: true, failures: [] });
    const tIn = tmsRecords.filter((t) => t.date >= "2026-11-26" && t.date <= "2026-11-30");
    expect(c.summary.tms.count).toBe(tIn.length);
    expect(c.summary.tms.litres.eq(sum(tIn.map((t) => t.litres)))).toBe(true);
    const r = runAll([...tmsRecords].reverse(), [...txns].reverse());
    expect(r.links.map((l) => l.key)).toEqual(c.links.map((l) => l.key));
  });

  it("finds the matches and gaps verified by hand", () => {
    const c = runAll();
    const count = (s: LinkStatus) => c.summary.linksByStatus[s];
    // Checked by hand on the sample: TMS rounds litres, some fills are pumped twice, Izusa Depo is another supplier.
    expect(count("MATCHED")).toBe(431);
    // 3 TMS fills dated 26/11 match pump records of 25/11 (in the November exports, not in the 26/11-01/12 ones).
    expect(count("MATCHED_DATE")).toBe(20);
    expect(count("MATCHED_SPLIT")).toBe(10);
    expect(count("LITRES_DIFFER")).toBe(18);
    // includes 1 "Default Station" fill with no pump record: no station in the TMS is a gap, never "other station"
    expect(count("NOT_IN_EXPORTS")).toBe(5);
    expect(count("OTHER_STATION")).toBe(99);
    expect(count("NOT_IN_TMS")).toBe(96);
    // includes the Deal Party PE fill of 27/11 (light vehicles the TMS does not track)
    expect(count("VEHICLE_NOT_IN_TMS")).toBe(67);
    const split = c.links.find((l) => l.status === "MATCHED_SPLIT" && l.regKey === "DGY267NC")!;
    expect([split.tmsLitres.toFixed(), split.systemLitres.toFixed()]).toEqual(["250", "250.07"]);
    // Every Izusa Depo fill with no pump record is "other station", never a gap; a gap is at a JBM station or has no station.
    expect(c.links.filter((l) => l.status === "NOT_IN_EXPORTS").every((l) => c.tmsById.get(l.tmsIds[0]!)!.station.startsWith("JBM") || l.flags.includes("STATION_UNKNOWN"))).toBe(true);
  });

  it("compares the whole of November: every record once, 95% of TMS fills at JBM stations matched", () => {
    const c = runAll(tmsRecords, txns, { from: "2026-11-01", to: "2026-11-30" });
    expect(c.integrity).toEqual({ ok: true, failures: [] });
    expect([c.summary.tms.count, c.summary.system.count]).toEqual([3631, 3800]);
    const l = c.summary.linksByStatus;
    expect([l.MATCHED, l.MATCHED_DATE, l.MATCHED_SPLIT, l.LITRES_DIFFER, l.NOT_IN_EXPORTS, l.OTHER_STATION, l.NOT_IN_TMS, l.VEHICLE_NOT_IN_TMS]).toEqual([2477, 77, 56, 88, 53, 880, 551, 495]);
    // Middelburg moved from FMS ("Middelburg Truckstop") to RPS on 20/11: both are the Middelburg site and both match the TMS.
    const mt = c.bySite.find((r) => r.depot === "Middelburg Truckstop")!;
    expect(mt.siteId).toBe("MIDDELBURG");
    expect(mt.statuses.MATCHED!.count).toBe(735);
    // Deal Party PE has no site yet: its fills are "not checked" at the invoice step, never silently passed.
    const dp = c.bySite.find((r) => r.depot === "Deal Party PE")!;
    expect([dp.siteId, dp.invoice.NOT_CHECKED!.count]).toEqual([null, 12]);
    // Invoice step over November: 31 groups match; the 5 differences are the ones verified in the reconcile golden test.
    expect([c.summary.groupsByStatus.MATCHED, c.summary.groupsByStatus.QTY_VARIANCE]).toEqual([31, 5]);
    // Fuel split: every November pump transaction in exactly one of the four categories, none uncategorised.
    expect(c.fuelSplit.map((r) => [r.categoryId, r.count, r.litres.toFixed(2), r.amount.toFixed(2)])).toEqual([
      ["QUADS", 2815, "884080.71", "26977070.10"],
      ["SUBCONTRACTORS", 203, "105335.22", "3179583.35"],
      ["COMBINED", 356, "145805.11", "4393466.25"],
      ["OWN_FLEET", 426, "91517.08", "2809903.90"],
    ]);
  });

  it("a day with no invoices loaded is 'no invoices', never a gap; invoiced vs dispensed covers invoiced groups only", () => {
    const c = runAll(tmsRecords, txns, { from: "2026-11-01", to: "2026-11-30" });
    const cov = invoiceRange(invoices)!;
    for (const t of txns.filter((x) => x.businessDate >= "2026-11-01" && x.businessDate <= "2026-11-30")) {
      const st = c.txInvoice.get(t.id)?.stage;
      if (st === "NO_INVOICES") expect(t.businessDate < cov.from || t.businessDate > cov.to).toBe(true);
      if (st === "NOT_INVOICED") expect(t.businessDate >= cov.from && t.businessDate <= cov.to).toBe(true);
    }
    const g = c.summary.groups;
    expect(g.matched + g.differ + g.notInvoiced + g.noInvoices + g.invoiceOnly).toBe(c.invoiceResult.matches.length);
    expect(g.noInvoices).toBeGreaterThan(0);
    expect(c.byDay.filter((d) => !d.invoiceCovered).every((d) => d.invoiceGaps === 0)).toBe(true);
    // 36 groups have an invoice line (31 match, 5 litres differ); their litre differences add up to invoiced − dispensed.
    const inv = c.summary.invoiced;
    expect(inv.groups).toBe(36);
    const withInv = c.invoiceResult.matches.filter((m) => m.invoiceQuantity !== null);
    expect(inv.invoicedLitres.minus(inv.dispensedLitres).eq(sum(withInv.map((m) => m.litreVariance!)))).toBe(true);
  });

  it("carries the invoice result through to each pump transaction", () => {
    const c = runAll();
    // The 26/11 golden invoices match exactly; PE Katanga has no invoices in the sample.
    const kat = txns.filter((t) => t.depot === "JBM PE Katanga" && t.businessDate === "2026-11-26");
    expect(kat.length).toBeGreaterThan(0);
    for (const t of kat) expect(c.txInvoice.get(t.id)!.stage).toBe("NOT_INVOICED");
    const kur = txns.filter((t) => t.depot === "JBM Kuruman" && t.businessDate === "2026-11-26");
    for (const t of kur) expect(c.txInvoice.get(t.id)!.stage).toBe("INVOICED");
  });
});
