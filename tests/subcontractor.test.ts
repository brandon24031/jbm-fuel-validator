/**
 * Subcontractor diesel orders (TMS order export): parsing, merging overlapping exports, linking to the pump
 * transaction by the transaction the TMS recorded, the fuel split, and a golden run on the sample exports.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/money";
import { importTmsCsv, isSubcontractor, regKey, tracksVehicle, type TmsRecord } from "@/lib/ingest/tms";
import { importSubcontractorOrdersCsv, looksLikeSubcontractorOrders, mergeOrders } from "@/lib/ingest/subcontractorOrders";
import { matchTms, type CompareSettings } from "@/lib/compare/tmsMatch";
import { compare } from "@/lib/compare/pipeline";
import { DEFAULT_SETTINGS, SEED_REFERENCE, SEED_TMS_STATIONS } from "@/lib/reference/seed";
import type { FuelTransaction } from "@/lib/domain/types";
import { HAS_SAMPLE, invoiceRange, loadSampleInvoices, loadSampleOrders, loadSampleTransactions, ORDERS_DIR, SAMPLE } from "./helpers";

const SETTINGS: CompareSettings = { litreTolerance: new Decimal(1), dateWindowDays: 1, maxSplitParts: 3 };
const HEAD = `"Order #","Subcontractor","Client","Pickup Location","Dropoff Location","POD Number","Diesel Order #","Fleet Registration","Litres","Created Time","Status","Depot","Transaction ID","TMS Order #","Fleet Registration","Litres","Odometer","Depot","Pump","Rand/Litre","Rand Total","Transaction Time"`;
const row = (o: { sub?: string; order?: string; reg?: string; ordered?: string; created?: string; status?: string; tx?: string; tmsOrder?: string; fillReg?: string; litres?: string; time?: string }) =>
  [
    "136", o.sub ?? "Mimaco Logistics", "Autoforce & AB (Pty) Ltd", "Kalagadi Mine", "BMLS Markman Depot", "1", o.order ?? "", o.reg ?? "", o.ordered ?? "", o.created ?? "", o.status ?? "Pending", "JBM Kuruman [JBMK]",
    o.tx ?? "", o.tmsOrder ?? "", o.fillReg ?? "", o.litres ?? "", "1000", "JBM Kuruman", "Pump 1", "30.72", "", o.time ?? "",
  ].map((c) => `"${c}"`).join(",");
const csv = (...rows: string[]) => `\uFEFF${HEAD}\n${rows.join("\n")}\n`;

describe("order export parsing", () => {
  it("is recognised by its header and reads the three kinds of row (repeated column names by position)", () => {
    const text = csv(
      row({ order: "AFB1", reg: "kbg 404-ec", ordered: "950", created: "2026-11-02 06:33:26", status: "Completed", tx: "2323811", tmsOrder: "AFB1", fillReg: "KBG404EC", litres: "949.5", time: "2026-11-02 06:55:05" }),
      row({ order: "AFB2", reg: "DGM170NC", ordered: "750", created: "2026-11-02 06:37:19" }),
      row({ sub: "", order: "", tx: "TXN-016459", tmsOrder: "OAFB-AFB9", fillReg: "KRX979EC", litres: "703.2", time: "2026-11-12 19:05:24" }),
    );
    expect(looksLikeSubcontractorOrders(text)).toBe(true);
    const r = importSubcontractorOrdersCsv(text, "export.csv");
    expect(r.ok, JSON.stringify(r.issues)).toBe(true);
    const [fill, open, only] = r.records;
    expect([fill!.kind, fill!.regKey, fill!.date, fill!.litres.toFixed(), fill!.order!.number, fill!.order!.transactionRef, fill!.order!.orderedLitres!.toFixed()]).toEqual(["SUBCONTRACTOR", "KBG404EC", "2026-11-02", "949.5", "AFB1", "2323811", "950"]);
    expect([open!.litres.toFixed(), open!.order!.transactionRef, open!.dateTime, open!.order!.orderedLitres!.toFixed()]).toEqual(["0", null, "2026-11-02T06:37:19", "750"]);
    // the fill whose order is not in the export carries the TMS order number, without the "OAFB-" prefix
    expect([only!.order!.number, only!.order!.subcontractor, only!.order!.fillOrderNumber]).toEqual(["AFB9", "", "AFB9"]);
    expect([r.from, r.to]).toEqual(["2026-11-02", "2026-11-12"]);
  });

  it("drops an open row for an order another line shows filled (by either order number), and keeps a two-part fill", () => {
    const r = importSubcontractorOrdersCsv(csv(
      row({ order: "AFB5", reg: "A1", ordered: "500", created: "2026-11-09 06:00:00" }),
      row({ sub: "", tx: "TXN-1", tmsOrder: "OAFB-AFB5", fillReg: "A1", litres: "480", time: "2026-11-09 07:00:00" }),
      row({ order: "AFB6", reg: "B1", ordered: "800", created: "2026-11-09 06:00:00", tx: "100", fillReg: "B1", litres: "400", time: "2026-11-09 07:00:00" }),
      row({ order: "AFB6", reg: "B1", ordered: "800", created: "2026-11-09 06:00:00", tx: "101", fillReg: "B1", litres: "400", time: "2026-11-09 07:05:00" }),
    ), "x.csv");
    expect(r.ok).toBe(true);
    expect(r.records.map((x) => x.order!.transactionRef)).toEqual(["TXN-1", "100", "101"]);
    expect(r.issues.map((i) => [i.row, i.code])).toEqual([[2, "ORDER_FILLED_IN_FILE"]]);
  });

  it("reports bad rows instead of dropping them", () => {
    const r = importSubcontractorOrdersCsv(csv(
      row({ order: "", tx: "" }),
      row({ order: "AFB7", reg: "C1", ordered: "x", created: "2026-11-09 06:00:00" }),
      row({ order: "AFB8", reg: "D1", ordered: "100", created: "2026-11-09 06:00:00", tx: "200", fillReg: "D1", litres: "100", time: "2026-11-31 07:00:00" }),
      row({ order: "AFB9", reg: "E1", ordered: "100", created: "2026-11-09 06:00:00", tx: "300", fillReg: "E1", litres: "100", time: "2026-11-09 07:00:00" }),
      row({ order: "AFB10", reg: "F1", ordered: "100", created: "2026-11-09 06:00:00", tx: "300", fillReg: "F1", litres: "100", time: "2026-11-09 07:00:00" }),
    ), "x.csv");
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => [i.row, i.code])).toEqual([[2, "ROW_INVALID"], [3, "ROW_INVALID"], [4, "ROW_INVALID"], [6, "DUPLICATE_IN_FILE"]]);
  });

  it("is not mistaken for the TMS diesel summary or an FMS/RPS export, and vice versa", () => {
    expect(looksLikeSubcontractorOrders(`"Fleet #","Fleet Registration","Date","Station","Litres","Captured Date/Time"\n`)).toBe(false);
    expect(importTmsCsv(csv(row({ order: "AFB1" })), "x.csv").issues[0]!.code).toBe("PROFILE_UNKNOWN");
  });
});

describe("merging overlapping order exports (latest wins, a fill is never undone)", () => {
  const parse = (...rows: string[]) => importSubcontractorOrdersCsv(csv(...rows), "x.csv").records.map((x, i) => ({ ...x, id: `n${i}` }));
  const openA = parse(row({ order: "AFB1", reg: "A1", ordered: "500", created: "2026-11-09 06:00:00" }))[0]!;
  const fillA = parse(row({ order: "AFB1", reg: "A1", ordered: "500", created: "2026-11-09 06:00:00", tx: "TXN-9", fillReg: "A1", litres: "480", time: "2026-11-09 07:00:00" }))[0]!;
  it("a fill replaces the open order it was dispensed against", () => {
    const m = mergeOrders([{ ...openA, id: "old" }], [fillA]);
    expect([m.remove, m.keep.length, m.skipped]).toEqual([["old"], 1, 0]);
  });
  it("…also when only the TMS order number on the fill names it", () => {
    const only = parse(row({ sub: "", tx: "TXN-9", tmsOrder: "OAFB-AFB1", fillReg: "A1", litres: "480", time: "2026-11-09 07:00:00" }))[0]!;
    expect(mergeOrders([{ ...openA, id: "old" }], [only]).remove).toEqual(["old"]);
  });
  it("an open order in an older export does not undo a stored fill", () => {
    const m = mergeOrders([{ ...fillA, id: "old" }], [openA]);
    expect([m.remove, m.keep.length, m.skipped]).toEqual([[], 0, 1]);
  });
  it("a fill whose order is not in the export keeps the order details stored for that transaction", () => {
    const only = parse(row({ sub: "", tx: "TXN-9", tmsOrder: "OAFB-AFB1", fillReg: "A1", litres: "480", time: "2026-11-09 07:00:00" }))[0]!;
    const m = mergeOrders([{ ...fillA, id: "old" }], [only]);
    expect(m.remove).toEqual(["old"]);
    expect([m.keep[0]!.order!.subcontractor, m.keep[0]!.order!.number, m.keep[0]!.station]).toEqual(["Mimaco Logistics", "AFB1", "JBM Kuruman [JBMK]"]);
  });
});

/* ------------------------------------------------------------------ */

let seq = 0;
function order(reg: string, date: string, litres: string, tx: string | null, sub = "Mimaco Logistics"): TmsRecord {
  seq++;
  return {
    id: `o${String(seq).padStart(4, "0")}`, sourceFile: "orders.csv", sourceRow: seq, fleetNumber: "", registration: reg, regKey: regKey(reg), controller: "", driver: "", employeeNumber: "",
    date, dateTime: `${date}T08:00:00`, hasTime: true, station: "JBM Kuruman [JBMK]", litres: new Decimal(tx ? litres : "0"), previousOdometer: null, currentOdometer: null, fuelPrice: null, fuelCost: null,
    company: "", source: "TMS order", capturedAt: `${date}T07:00:00`, updatedAt: null, kind: "SUBCONTRACTOR",
    order: { number: `AFB${seq}`, subcontractor: sub, client: "", status: "", orderedLitres: new Decimal(litres), transactionRef: tx, fillOrderNumber: null },
  };
}
function fleet(reg: string, date: string, litres: string): TmsRecord {
  return { ...order(reg, date, litres, "x"), id: `t${++seq}`, kind: "FLEET", order: null, source: "TMS", fleetNumber: `AF - ${reg}`, litres: new Decimal(litres) };
}
function pump(reg: string, date: string, litres: string, externalId: string, profileCode = "RPS", fleetGroup = "COMBINED", vehicle = "AUTOFORCE - MIMACO"): FuelTransaction {
  const l = new Decimal(litres);
  return {
    id: `${profileCode}:${externalId}`, profileCode, sourceFile: "rps.csv", sourceRow: ++seq, externalId, businessDate: date, timestamp: `${date}T08:30:00`, altBusinessDate: null,
    depot: "JBM Kuruman", fleetGroup, registration: reg, vehicle, litres: l, unitPrice: new Decimal("30.72"), amount: l.times("30.72").toDecimalPlaces(2), type: null,
  };
}
const run = (t: TmsRecord[], s: FuelTransaction[]) =>
  matchTms({ period: { from: "2026-11-10", to: "2026-11-12" }, tms: t, transactions: s, siteOf: new Map(s.map((x) => [x.id, "KURUMAN"])), stationSites: new Map([["JBM KURUMAN [JBMK]", new Set(["KURUMAN"])]]), tmsVehicles: new Set(t.filter(tracksVehicle).map((x) => x.regKey)), settings: SETTINGS });
const byStatus = (r: ReturnType<typeof run>) => r.links.map((l) => [l.status, l.tmsIds.length, l.systemIds.length, l.flags.join(",")]);

describe("linking orders to pump transactions", () => {
  it("links by the transaction on the order only: TXN- is RPS, a plain number FMS", () => {
    const r = run([order("A1", "2026-11-10", "480", "TXN-017165"), order("B1", "2026-11-11", "300", "2323811")], [pump("A1", "2026-11-10", "480.4", "017165"), pump("B1", "2026-11-11", "300", "2323811", "FMS")]);
    expect(byStatus(r)).toEqual([["MATCHED", 1, 1, ""], ["MATCHED", 1, 1, ""]]);
    expect(r.integrity.ok).toBe(true);
  });
  it("never links by vehicle and litres: a referenced transaction that is not in the exports is a gap", () => {
    const r = run([order("A1", "2026-11-10", "480", "TXN-999999")], [pump("A1", "2026-11-10", "480", "017165")]);
    expect(byStatus(r).sort()).toEqual([["NOT_IN_EXPORTS", 1, 0, ""], ["NOT_IN_TMS", 0, 1, ""]]);
  });
  it("shows litres and registration that do not agree with the linked pump record", () => {
    const r = run([order("A1", "2026-11-10", "480", "TXN-1"), order("C1", "2026-11-10", "200", "TXN-2")], [pump("A1", "2026-11-10", "470", "1"), pump("C2", "2026-11-10", "200", "2")]);
    expect(byStatus(r)).toEqual([["LITRES_DIFFER", 1, 1, ""], ["MATCHED", 1, 1, "REG_DIFFERS"]]);
  });
  it("an order with no fill is listed as such, never a gap; litres 0", () => {
    const r = run([order("A1", "2026-11-11", "500", null)], []);
    expect(byStatus(r)).toEqual([["ORDER_OPEN", 1, 0, ""]]);
    expect(r.links[0]!.tmsLitres.toFixed()).toBe("0");
  });
  it("a real subcontractor's pump fill with no order is a gap; an Autoforce vehicle's is not", () => {
    const r = run([order("A1", "2026-11-10", "100", "TXN-1"), order("OWN1", "2026-11-10", "80", "TXN-2", "AUTOFORCE")], [pump("A1", "2026-11-10", "100", "1"), pump("A1", "2026-11-12", "300", "3"), pump("OWN1", "2026-11-10", "80", "2"), pump("OWN1", "2026-11-12", "60", "4")]);
    expect(byStatus(r).sort()).toEqual([["MATCHED", 1, 1, ""], ["MATCHED", 1, 1, ""], ["NOT_IN_TMS", 0, 1, ""], ["VEHICLE_NOT_IN_TMS", 0, 1, ""]]);
  });
  it("the order's link comes first: a diesel-summary fill cannot take the order's transaction", () => {
    const r = run([fleet("A1", "2026-11-10", "480"), order("A1", "2026-11-10", "480", "TXN-1")], [pump("A1", "2026-11-10", "480", "1")]);
    expect(r.links.find((l) => l.status === "MATCHED")!.tmsIds[0]!.startsWith("o")).toBe(true);
    expect(byStatus(r).sort()).toEqual([["MATCHED", 1, 1, ""], ["NOT_IN_EXPORTS", 1, 0, ""]]);
  });
  it("a pump fill missing in the TMS next to an unfilled order of the same vehicle is flagged on both, never linked", () => {
    const r = run([order("A1", "2026-11-10", "400", null), order("B1", "2026-11-10", "400", null)], [pump("A1", "2026-11-11", "400", "1"), pump("B1", "2026-11-12", "400", "2")]);
    expect(byStatus(r).sort()).toEqual([["NOT_IN_TMS", 0, 1, ""], ["NOT_IN_TMS", 0, 1, "OPEN_ORDER_NEARBY"], ["ORDER_OPEN", 1, 0, ""], ["ORDER_OPEN", 1, 0, "OPEN_ORDER_NEARBY"]]);
    expect(r.links.find((l) => l.flags.includes("OPEN_ORDER_NEARBY") && l.status === "ORDER_OPEN")!.regKey).toBe("A1");
  });
  it("the same transaction number in two exports is resolved by the ref's format, else flagged", () => {
    const both = [pump("A1", "2026-11-10", "480", "555", "RPS"), pump("A1", "2026-11-10", "480", "555", "FMS")];
    expect(run([order("A1", "2026-11-10", "480", "TXN-555")], both).links.find((l) => l.status === "MATCHED")!.systemIds).toEqual(["RPS:555"]);
    const r = run([order("A1", "2026-11-10", "480", "TXN-555"), order("A1", "2026-11-10", "480", "TXN-555")], both.slice(0, 1));
    expect(r.links.find((l) => l.status === "NOT_IN_EXPORTS")!.flags).toEqual(["REF_CONFLICT"]);
  });
});

describe("fuel split", () => {
  it("a pump transaction linked to a subcontractor's order is Subcontractors, whatever account it was pumped on", () => {
    const tms = [order("A1", "2026-11-10", "100", "TXN-1"), order("OWN1", "2026-11-10", "80", "TXN-2", "AUTOFORCE")];
    const tx = [pump("A1", "2026-11-10", "100", "1"), pump("OWN1", "2026-11-10", "80", "2", "RPS", "COMBINED", "AUTOFORCE")];
    const c = compare({ period: { from: "2026-11-10", to: "2026-11-12" }, tms, transactions: tx, invoices: [], reference: SEED_REFERENCE, validation: DEFAULT_SETTINGS, compare: SETTINGS, tmsStations: [], invoiceCoverage: null, tmsVehicles: new Set() });
    expect(c.fuelSplit.filter((r) => r.count).map((r) => [r.categoryId, r.count])).toEqual([["SUBCONTRACTORS", 1], ["OWN_FLEET", 1]]);
    expect(isSubcontractor(tms[1]!.order)).toBe(false);
    expect(c.integrity.ok).toBe(true);
  });
});

/* ------------------------------------------------------------------ */

const HAS_ORDERS = HAS_SAMPLE && existsSync(ORDERS_DIR) && readdirSync(ORDERS_DIR).some((f) => f.endsWith(".csv"));

describe.skipIf(!HAS_ORDERS)("golden: sample order exports with the TMS and the November exports", () => {
  it("every order export is read without errors", () => {
    for (const f of readdirSync(ORDERS_DIR).filter((x) => x.endsWith(".csv"))) {
      const r = importSubcontractorOrdersCsv(readFileSync(join(ORDERS_DIR, f), "utf8"), f);
      expect(r.issues.filter((i) => i.severity === "ERROR"), f).toEqual([]);
    }
    const orders = loadSampleOrders();
    expect([orders.length, orders.filter((o) => o.order!.transactionRef).length]).toEqual([379, 302]);
  });

  it("November: every record once; every linked fill matches its pump record exactly; the fuel split moves to Subcontractors", async () => {
    const orders = loadSampleOrders();
    const tmsDir = join(SAMPLE, "TMS");
    const fleetTms = importTmsCsv(readFileSync(join(tmsDir, readdirSync(tmsDir).filter((x) => x.endsWith(".csv")).sort().at(-1)!), "utf8"), "tms.csv").records;
    const all = [...fleetTms, ...orders];
    const invoices = await loadSampleInvoices();
    const input = {
      period: { from: "2026-11-01", to: "2026-11-30" }, tms: all, transactions: loadSampleTransactions(), invoices, reference: SEED_REFERENCE,
      validation: DEFAULT_SETTINGS, compare: SETTINGS, tmsStations: Object.entries(SEED_TMS_STATIONS).map(([siteId, names]) => ({ siteId, names })), invoiceCoverage: invoiceRange(invoices), tmsVehicles: new Set(all.filter(tracksVehicle).map((t) => t.regKey)),
    };
    const c = compare(input);
    expect(c.integrity).toEqual({ ok: true, failures: [] });
    const l = c.summary.linksByStatus;
    // Against the run without orders (compare.test.ts): 243 order fills match pump records the TMS did not have
    // (vehicle not in TMS 495 -> 220), 32 subcontractor pump fills have no order (NOT_IN_TMS 551 -> 583).
    expect([l.MATCHED, l.MATCHED_DATE, l.MATCHED_SPLIT, l.LITRES_DIFFER, l.NOT_IN_EXPORTS, l.OTHER_STATION, l.NOT_IN_TMS, l.VEHICLE_NOT_IN_TMS, l.ORDER_OPEN]).toEqual([2720, 77, 56, 88, 60, 880, 583, 220, 66]);
    // Every order fill found in the exports matches exactly; one was ordered for Middelburg and pumped at Kuruman.
    const orderLinks = c.links.filter((x) => x.tmsIds.some((id) => c.tmsById.get(id)!.kind === "SUBCONTRACTOR"));
    expect(orderLinks.filter((x) => x.systemIds.length && (x.status !== "MATCHED" || x.flags.length)).map((x) => [x.status, x.flags.join(), c.tmsById.get(x.tmsIds[0]!)!.station, c.txById.get(x.systemIds[0]!)!.depot])).toEqual([["MATCHED", "STATION_DIFFERS", "JBM Middelburg [JBMM]", "JBM Kuruman"]]);
    // The 7 order fills not in the exports are all LCR Trading's (client Steinforce) truck JHY835EC at Markman RPS.
    const missing = orderLinks.filter((x) => x.status === "NOT_IN_EXPORTS").map((x) => c.tmsById.get(x.tmsIds[0]!)!);
    expect(missing.length).toBe(7);
    expect(missing.every((t) => t.regKey === "JHY835EC" && t.order!.transactionRef!.startsWith("TXN-"))).toBe(true);
    expect([c.summary.tmsOrders.count, c.summary.tmsOrders.litres.toFixed(2)]).toEqual([316, "103409.88"]);
    expect(c.fuelSplit.map((r) => [r.categoryId, r.count, r.litres.toFixed(2), r.amount.toFixed(2)])).toEqual([
      ["QUADS", 2815, "884080.71", "26977070.10"],
      ["SUBCONTRACTORS", 240, "115890.33", "3504876.88"],
      ["COMBINED", 319, "135250.00", "4068172.72"],
      ["OWN_FLEET", 426, "91517.08", "2809903.90"],
    ]);
    const love = c.bySubcontractor.find((r) => r.name === "Love Investments")!;
    expect([love.records.count, love.records.litres.toFixed(2), love.statuses.MATCHED!.count, love.statuses.ORDER_OPEN!.count]).toEqual([27, "17761.27", 26, 1]);
    // order-independent
    const r = compare({ ...input, tms: [...all].reverse(), transactions: [...input.transactions].reverse() });
    expect(r.links.map((x) => x.key)).toEqual(c.links.map((x) => x.key));
  });
});
