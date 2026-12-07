import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/ingest/csv/parse";
import { businessDateOf, importTransactionsCsv } from "@/lib/ingest/csv/profiles";
import { CSV_DIR, HAS_SAMPLE } from "./helpers";

const read = (f: string) => readFileSync(join(CSV_DIR, f), "utf8");

describe("CSV parser", () => {
  it("handles quotes, escaped quotes, embedded commas/newlines, CRLF and BOM", () => {
    const text = '﻿a,b,c\r\n"1,5","he said ""hi""","line1\nline2"\r\n,,\r\n';
    expect(parseCsv(text)).toEqual([
      ["a", "b", "c"],
      ["1,5", 'he said "hi"', "line1\nline2"],
      ["", "", ""],
    ]);
  });
  it("rejects a truncated quoted field", () => {
    expect(() => parseCsv('a,"b')).toThrow();
  });
});

describe("export profiles", () => {
  it("skips FMS account payments (one column short) as not fuel, and still rejects any other short row", () => {
    const head = "Date,Time,Depot,Trans Id,P/Orderno,DelNoteNo,Reg No,Vehicle,Litres Dispensed,Product,Price,Total,Mileage/Hrs Before,Mileage/Hrs After,Consumption,Funds Before,Trans Amount,Funds After,Pump";
    const fill = "2026-11-26,00-41 am,JBM PE Katanga,2339857,78233,567564,gen03,AUTOFORCE,300.23,50ppm,30.7200,9223.07,56654.00,90989.00,0.01,-1103120.77,9223.07,-1112343.84,Pump 1";
    const payment = "2026-11-03,09-07 am,Payment,507802,,,,,,,,,,,,-811831.62,500000.00,-311831.62";
    const ok = importTransactionsCsv([head, fill, payment].join("\n"), { fileName: "FMS - COMB - x.csv" });
    expect(ok.ok).toBe(true);
    expect(ok.transactions).toHaveLength(1);
    expect(ok.skipped).toEqual([{ row: 3, reason: "Account payment (funds top-up), not a fuel sale" }]);
    expect(ok.issues.map((i) => [i.severity, i.code])).toEqual([["INFO", "ROW_NOT_FUEL"]]);
    const bad = importTransactionsCsv([head, fill, payment.replace("Payment", "JBM Kuruman")].join("\n"), { fileName: "FMS - COMB - x.csv" });
    expect(bad.ok).toBe(false);
    expect(bad.issues[0]!.code).toBe("COLUMN_COUNT");
  });

  it.skipIf(!HAS_SAMPLE).each([
    ["FMS - COMB - 26-1 DEC.csv", "FMS", "COMBINED", 159],
    ["FMS - QUADS - 26-1 DEC.csv", "FMS", "QUADS", 163],
    ["RPS - COMB - 26-1 DEC.csv", "RPS", "COMBINED", 108],
    ["RPS - QUADS - 26-1 DEC.csv", "RPS", "QUADS", 372],
    ["RPS - SUBS - 26-1 DEC.csv", "RPS", "SUBCONTRACTORS", 8],
    // November exports (account payments in the FMS files are skipped, see below)
    ["FMS - COMB - NOV-DEC 2026.csv", "FMS", "COMBINED", 634],
    ["FMS - QUADS - NOV-DEC 2026.csv", "FMS", "QUADS", 1667],
    ["RPS - COMB - NOV-DEC 2026.csv", "RPS", "COMBINED", 312],
    ["RPS - QUADS - NOV-DEC 2026.csv", "RPS", "QUADS", 1227],
    ["RPS - SUBS - NOV-DEC 2026.csv", "RPS", "SUBCONTRACTORS", 124],
  ])("%s -> profile %s, fleet %s, %i rows, no errors", (file, profile, fleet, rows) => {
    const r = importTransactionsCsv(read(file), { fileName: file });
    expect(r.issues.filter((i) => i.severity === "ERROR")).toEqual([]);
    expect(r.profile?.code).toBe(profile);
    expect(r.fleetGroup).toBe(fleet);
    expect(r.transactions).toHaveLength(rows);
    expect(r.transactions.every((t) => t.fleetGroup === fleet)).toBe(true);
  });

  it.skipIf(!HAS_SAMPLE)("parses FMS rows exactly (24h time with redundant am/pm, decimals as strings)", () => {
    const r = importTransactionsCsv(read("FMS - COMB - 26-1 DEC.csv"), { fileName: "FMS - COMB - 26-1 DEC.csv" });
    const t = r.transactions[0]!;
    expect(t.externalId).toBe("2339857");
    expect(t.timestamp).toBe("2026-11-26T00:41:00");
    expect(t.businessDate).toBe("2026-11-26");
    expect(t.depot).toBe("JBM PE Katanga");
    expect(t.litres.toFixed()).toBe("300.23");
    expect(t.unitPrice.toFixed()).toBe("30.72");
    expect(t.amount.toFixed()).toBe("9223.07");
    const pm = r.transactions.find((x) => x.externalId === "2340242")!;
    expect(pm.timestamp).toBe("2026-11-26T15:17:00");
  });

  it.skipIf(!HAS_SAMPLE)("parses RPS rows: keeps leading zeros, dispensed date drives the business day, litres = credit - debit", () => {
    const r = importTransactionsCsv(read("RPS - SUBS - 26-1 DEC.csv"), { fileName: "RPS - SUBS - 26-1 DEC.csv" });
    const t = r.transactions[0]!;
    expect(t.externalId).toBe("021093");
    expect(t.timestamp).toBe("2026-12-01T13:02:33");
    expect(t.altBusinessDate).toBe("2026-12-01");
    expect(t.litres.toFixed()).toBe("400");
    expect(t.amount.toFixed()).toBe("11904");
    expect(t.registration).toBe("HWT914EC");
  });

  it.skipIf(!HAS_SAMPLE)("dates a row created on 25/11 but dispensed on 26/11 as 26/11", () => {
    const r = importTransactionsCsv(read("RPS - QUADS - 26-1 DEC.csv"), { fileName: "RPS - QUADS - 26-1 DEC.csv" });
    const crossDay = r.transactions.filter((t) => t.altBusinessDate === "2026-11-25");
    expect(crossDay.length).toBeGreaterThan(0);
    expect(crossDay.every((t) => t.businessDate === "2026-11-26")).toBe(true);
  });

  it("reports bad rows instead of dropping them", () => {
    const text = 'Date,Time,Depot,Trans Id,Reg No,Vehicle,Litres Dispensed,Price,Total\n2026-11-26,00-41 am,JBM Kuruman,1,ABC,V,12.5x,30.72,384\n2026-11-31,00-41 am,JBM Kuruman,2,ABC,V,1,30.72,30.72\n2026-11-26,01-00 am,JBM Kuruman,1,ABC,V,1,30.72,30.72\n';
    const r = importTransactionsCsv(text, { fileName: "FMS - COMB.csv" });
    expect(r.ok).toBe(false);
    // row 2: bad litres; row 3: 31 November; row 4: reuses id 1 from row 2 (suspicious even though row 2 was rejected)
    expect(r.issues.map((i) => [i.row, i.code])).toEqual([
      [2, "ROW_INVALID"],
      [3, "ROW_INVALID"],
      [4, "DUPLICATE_IN_FILE"],
    ]);
    expect(r.issues[0]!.message).toContain("12.5x");
    expect(r.transactions).toEqual([]);
  });

  it("refuses a file whose headers match no profile", () => {
    const r = importTransactionsCsv("foo,bar\n1,2\n", { fileName: "x.csv" });
    expect(r.ok).toBe(false);
    expect(r.issues[0]!.code).toBe("PROFILE_UNKNOWN");
  });

  it("applies offset and cutoff hours when deriving the business date", () => {
    expect(businessDateOf("2026-11-26T23:30:00", 0, 0)).toBe("2026-11-26");
    expect(businessDateOf("2026-11-26T23:30:00", 2, 0)).toBe("2026-11-27");
    expect(businessDateOf("2026-11-27T05:59:00", 0, 6)).toBe("2026-11-26");
    expect(businessDateOf("2026-12-31T23:00:00", 1, 0)).toBe("2027-01-01");
  });
});
