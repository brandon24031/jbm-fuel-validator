import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sitesToDiscover } from "@/lib/reference/discover";
import { SEED_REFERENCE, SEED_TMS_STATIONS } from "@/lib/reference/seed";
import { HAS_SAMPLE, loadSampleTransactions } from "./helpers";

describe("site discovery", () => {
  const rules = SEED_REFERENCE.mappingRules;
  const siteStations = Object.values(SEED_TMS_STATIONS).flat();

  it("creates one site per unseen depot and per unseen TMS station, nothing for known ones", () => {
    const out = sitesToDiscover({
      depots: [
        { profileCode: "RPS", depot: "Markman Ranger Road" },
        { profileCode: "RPS", depot: "Deal Party PE" },
        { profileCode: "RPS", depot: "  deal  party pe " }, // same depot, spelled differently
        { profileCode: "FMS", depot: "Deal Party PE" }, // same name in another export is another depot
      ],
      stations: ["JBM Kuruman [JBMK]", "jbm kuruman [jbmk] ", "Izusa Depo"],
      rules,
      siteStations,
    });
    expect(out.map((s) => [s.name, s.discoveredFrom, s.mappingRule?.profileCode ?? null, s.tmsStationNames])).toEqual([
      ["Deal Party PE", 'FMS depot "Deal Party PE"', "FMS", []],
      ["Deal Party PE", 'RPS depot "Deal Party PE"', "RPS", []],
      ["Izusa Depo", 'TMS station "Izusa Depo"', null, ["Izusa Depo"]],
    ]);
    expect(new Set(out.map((s) => s.id)).size).toBe(3);
  });

  it("gives the same ids every time (two imports at once create one site) and the ids the migration uses", () => {
    const a = sitesToDiscover({ depots: [{ profileCode: "RPS", depot: "Deal Party PE" }], stations: [], rules, siteStations });
    const b = sitesToDiscover({ depots: [{ profileCode: "RPS", depot: "DEAL PARTY  PE" }], stations: [], rules, siteStations });
    expect(a[0]!.id).toBe(b[0]!.id);
    // md5("RPS|DEAL PARTY PE"), first 12 hex digits: the migration computes the same in SQL
    expect(a[0]!.id).toBe("NEW_" + createHash("md5").update("RPS|DEAL PARTY PE").digest("hex").slice(0, 12));
    expect(a[0]!.mappingRule!.id).toBe(a[0]!.id.replace("NEW_", "NEWMAP_"));
  });

  it("an exclusion rule counts as handled", () => {
    expect(sitesToDiscover({ depots: [{ profileCode: "RPS", depot: "Test pump" }], stations: [], rules: [{ profileCode: "RPS", depotValue: "TEST PUMP" }], siteStations })).toEqual([]);
  });

  it.skipIf(!HAS_SAMPLE)("in the sample exports only Deal Party PE is new", () => {
    const seen = new Map(loadSampleTransactions().map((t) => [`${t.profileCode}|${t.depot}`, { profileCode: t.profileCode, depot: t.depot }]));
    expect(sitesToDiscover({ depots: [...seen.values()], stations: [], rules, siteStations }).map((s) => s.discoveredFrom)).toEqual(['RPS depot "Deal Party PE"']);
  });
});
