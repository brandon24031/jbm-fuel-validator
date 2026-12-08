/**
 * Independent re-check of the comparison over the real sample data (skipped without it).
 * Nothing here reuses the matcher: every line's result is re-derived from its raw records, every total is recomputed
 * from the input files, and a search proves no match was missed.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Decimal, sum } from "@/lib/money";
import { importTmsCsv, regKey, tracksVehicle, type TmsRecord } from "@/lib/ingest/tms";
import { importTransactionsCsv } from "@/lib/ingest/csv/profiles";
import { parseCsv } from "@/lib/ingest/csv/parse";
import { compare, type Comparison } from "@/lib/compare/pipeline";
import { isUnknownStation, stationKey, type CompareSettings } from "@/lib/compare/tmsMatch";
import { DEFAULT_SETTINGS, SEED_REFERENCE, SEED_TMS_STATIONS } from "@/lib/reference/seed";
import type { FuelTransaction, Invoice } from "@/lib/domain/types";
import { CSV_DIR, HAS_SAMPLE, invoiceRange, loadSampleInvoices, loadSampleOrders, loadSampleTransactions, ORDERS_DIR, SAMPLE } from "./helpers";

const SETTINGS: CompareSettings = { litreTolerance: new Decimal(1), dateWindowDays: 1, maxSplitParts: 3, placesApartMinutes: 60 };
const TMS_DIR = join(SAMPLE, "TMS");
const HAS_ALL = HAS_SAMPLE && existsSync(TMS_DIR) && existsSync(ORDERS_DIR);
const PERIOD = { from: "2026-11-01", to: "2026-11-30" };
const dayNo = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const inP = (d: string) => d >= PERIOD.from && d <= PERIOD.to;

describe.skipIf(!HAS_ALL)("independent re-check: November, all sample data", () => {
  let tms: TmsRecord[];
  let txns: FuelTransaction[];
  let invoices: Invoice[];
  let c: Comparison;
  beforeAll(async () => {
    const f = readdirSync(TMS_DIR).filter((x) => x.endsWith(".csv")).sort().at(-1)!;
    tms = [...importTmsCsv(readFileSync(join(TMS_DIR, f), "utf8"), f).records, ...loadSampleOrders()];
    txns = loadSampleTransactions();
    invoices = await loadSampleInvoices();
    c = compare({
      period: PERIOD, tms, transactions: txns, invoices, reference: SEED_REFERENCE, validation: DEFAULT_SETTINGS, compare: SETTINGS,
      tmsStations: Object.entries(SEED_TMS_STATIONS).map(([siteId, names]) => ({ siteId, names })), invoiceCoverage: invoiceRange(invoices),
      tmsVehicles: new Set(tms.filter(tracksVehicle).map((t) => t.regKey)),
    });
  });

  it("every export row is a transaction or a listed skip (account top-ups), none dropped", () => {
    for (const f of readdirSync(CSV_DIR).filter((x) => x.endsWith(".csv"))) {
      const text = readFileSync(join(CSV_DIR, f), "utf8");
      const rows = parseCsv(text).slice(1).filter((r) => r.some((x) => x.trim())).length;
      const r = importTransactionsCsv(text, { fileName: f });
      expect(r.issues.filter((i) => i.severity === "ERROR"), f).toEqual([]);
      expect(r.transactions.length + r.skipped.length, f).toBe(rows);
      expect(r.skipped.every((s) => s.reason.startsWith("Account payment")), f).toBe(true);
    }
  });

  it("totals recompute from the inputs", () => {
    expect(c.integrity).toEqual({ ok: true, failures: [] });
    const tIn = tms.filter((t) => inP(t.date));
    const sIn = txns.filter((t) => inP(t.businessDate));
    expect([c.summary.tms.count, c.summary.tms.litres.toFixed(2)]).toEqual([tIn.length, sum(tIn.map((t) => t.litres)).toFixed(2)]);
    expect([c.summary.system.count, c.summary.system.litres.toFixed(2)]).toEqual([sIn.length, sum(sIn.map((t) => t.litres)).toFixed(2)]);
    expect(c.txCategory.size).toBe(sIn.length);
    // Every confirmed invoice line of the period is in exactly one invoice group or a not-counted exception.
    const held = new Map<string, number>();
    for (const m of c.invoiceResult.matches) if (m.invoiceLineId) held.set(m.invoiceLineId, (held.get(m.invoiceLineId) ?? 0) + 1);
    for (const e of c.invoiceResult.exceptions) if (e.holdsRecords) for (const id of e.invoiceLineIds ?? []) held.set(id, (held.get(id) ?? 0) + 1);
    const lines = invoices.filter((i) => inP(i.date)).flatMap((i) => i.lines);
    expect(lines.filter((l) => held.get(l.id) !== 1)).toEqual([]);
  });

  it("every line's result follows from its own records", () => {
    const tol = SETTINGS.litreTolerance;
    const stationSites = new Map(Object.entries(SEED_TMS_STATIONS).flatMap(([site, names]) => names.map((n) => [stationKey(n), site] as const)));
    const wrong: string[] = [];
    for (const l of c.links) {
      const T = l.tmsIds.map((id) => c.tmsById.get(id)!);
      const S = l.systemIds.map((id) => c.txById.get(id)!);
      const within = sum(S.map((x) => x.litres)).minus(sum(T.map((x) => x.litres))).abs().lte(tol);
      const dd = Math.max(0, ...T.flatMap((a) => S.map((b) => Math.abs(dayNo(a.date) - dayNo(b.businessDate)))));
      const sameVehicle = T.every((x) => x.kind === "SUBCONTRACTOR" || S.every((y) => regKey(y.registration) === x.regKey));
      const order = T.length === 1 && T[0]!.kind === "SUBCONTRACTOR";
      const one = T.length === 1 && S.length === 1;
      const ok = {
        MATCHED: one && dd === 0 && within && sameVehicle,
        MATCHED_DATE: one && dd >= 1 && dd <= SETTINGS.dateWindowDays && within && sameVehicle,
        MATCHED_SPLIT: T.length + S.length >= 3 && Math.min(T.length, S.length) === 1 && within && sameVehicle && dd <= SETTINGS.dateWindowDays,
        LITRES_DIFFER: one && !within && sameVehicle && (order || dd === 0),
        NOT_IN_EXPORTS: T.length === 1 && !S.length && (order || stationSites.has(stationKey(T[0]!.station)) || isUnknownStation(T[0]!.station)),
        OTHER_STATION: T.length === 1 && !S.length && !order && !stationSites.has(stationKey(T[0]!.station)) && !isUnknownStation(T[0]!.station),
        NOT_IN_TMS: !T.length && S.length === 1,
        VEHICLE_NOT_IN_TMS: !T.length && S.length === 1 && !tms.some((t) => tracksVehicle(t) && t.regKey === regKey(S[0]!.registration)),
        ORDER_OPEN: order && !S.length && !T[0]!.order!.transactionRef,
      }[l.status];
      if (!ok) wrong.push(`${l.status} ${l.key}`);
      // Subcontractor orders link only by the transaction the TMS recorded.
      if (order && S.length) expect(S[0]!.externalId).toBe(T[0]!.order!.transactionRef!.replace(/^TXN-/i, ""));
    }
    expect(wrong).toEqual([]);
  });

  it("no match was missed: no unmatched TMS fill and unmatched pump record of one vehicle fit together", () => {
    const tol = SETTINGS.litreTolerance;
    const freeT = c.links.filter((l) => l.status === "NOT_IN_EXPORTS" || l.status === "OTHER_STATION").map((l) => c.tmsById.get(l.tmsIds[0]!)!).filter((t) => t.kind === "FLEET");
    const freeS = c.links.filter((l) => l.status === "NOT_IN_TMS" || l.status === "VEHICLE_NOT_IN_TMS").map((l) => c.txById.get(l.systemIds[0]!)!);
    const byVeh = new Map<string, FuelTransaction[]>();
    for (const s of freeS) byVeh.set(regKey(s.registration), [...(byVeh.get(regKey(s.registration)) ?? []), s]);
    const missed: string[] = [];
    for (const t of freeT) {
      const S = (byVeh.get(t.regKey) ?? []).filter((s) => Math.abs(dayNo(t.date) - dayNo(s.businessDate)) <= SETTINGS.dateWindowDays);
      // one to one
      for (const s of S) if (s.litres.minus(t.litres).abs().lte(tol)) missed.push(`${t.id} = ${s.id}`);
      // two or three pump records making up the fill
      for (let i = 0; i < S.length; i++) for (let k = i + 1; k < S.length; k++) {
        if (S[i]!.litres.plus(S[k]!.litres).minus(t.litres).abs().lte(tol)) missed.push(`${t.id} = ${S[i]!.id} + ${S[k]!.id}`);
        for (let m = k + 1; m < S.length; m++) if (S[i]!.litres.plus(S[k]!.litres).plus(S[m]!.litres).minus(t.litres).abs().lte(tol)) missed.push(`${t.id} = 3 parts`);
      }
    }
    expect(missed).toEqual([]);
  });

  it("the order number printed on FMS pump records never contradicts the TMS order link", () => {
    const byTx = new Map<string, string>();
    for (const f of readdirSync(CSV_DIR).filter((x) => x.startsWith("FMS"))) {
      const rows = parseCsv(readFileSync(join(CSV_DIR, f), "utf8"));
      const h = rows[0]!.map((x) => x.trim());
      for (const r of rows.slice(1)) if (r[h.indexOf("P/Orderno")]?.trim()) byTx.set(`FMS:${r[h.indexOf("Trans Id")]!.trim()}`, r[h.indexOf("P/Orderno")]!.trim().toUpperCase());
    }
    let agree = 0;
    for (const l of c.links) {
      const o = l.tmsIds.map((id) => c.tmsById.get(id)!.order).find((x) => x?.transactionRef);
      if (!o || !l.systemIds.length) continue;
      const printed = byTx.get(l.systemIds[0]!);
      if (!printed?.startsWith("AFB")) continue;
      expect([o.number, o.fillOrderNumber]).toContain(printed);
      agree++;
    }
    expect(agree).toBeGreaterThan(100);
  });
});
