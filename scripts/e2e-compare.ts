/**
 * End-to-end test of the comparison workflow (TMS -> FMS/RPS -> invoices) over HTTP, against a running app and a
 * THROWAWAY database. Run it with scripts/Run-E2E-Compare.ps1, which builds the app in a separate folder and
 * prepares a fresh fuel_validator_e2e database; or by hand:
 *
 *   DATABASE_URL=<e2e db> BASE_URL=http://127.0.0.1:3092 APP_DIR=<built app folder> npx tsx scripts/e2e-compare.ts
 *
 * Uses the real sample files (sample_data/, never committed). Expected figures are the ones verified by hand in
 * tests/compare.test.ts: the database, upload and export paths must give exactly the same answer as the engine.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import ExcelJS from "exceljs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3092";
const DB = process.env.DATABASE_URL!;
if (!/_e2e\b/.test(DB)) throw new Error("Refusing to run: DATABASE_URL must point at an *_e2e database");
const APP_DIR = process.env.APP_DIR ?? ".";
const SAMPLE = fileURLToPath(new URL("../sample_data", import.meta.url));
const db = new pg.Client({ connectionString: DB });
const manifest = JSON.parse(readFileSync(join(APP_DIR, ".next/server/server-reference-manifest.json"), "utf8")) as { node: Record<string, { exportedName: string }> };
const actionId = (name: string) => Object.entries(manifest.node).find(([, v]) => v.exportedName === name)![0];

let failures = 0;
function check(cond: unknown, what: string) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${what}`);
  if (!cond) failures++;
}

async function session(username: string, roleName: string): Promise<string> {
  const role = (await db.query(`SELECT id FROM "Role" WHERE name=$1`, [roleName])).rows[0];
  const id = "e2e_" + username;
  await db.query(
    `INSERT INTO "User"(id, username, "displayName", "passwordHash", "roleId", "mustChangePassword", "updatedAt") VALUES ($1,$2,$2,'x',$3,false,now())
     ON CONFLICT (username) DO UPDATE SET "roleId"=$3`,
    [id, username, role.id],
  );
  const token = randomBytes(32).toString("base64url");
  await db.query(`INSERT INTO "Session"(id, "userId", "expiresAt") VALUES ($1, $2, now() + interval '2 hours')`, [createHash("sha256").update(token).digest("hex"), id]);
  return `fv_session=${token}`;
}

async function upload(cookie: string, path: string, name: string, bytes: Uint8Array) {
  const fd = new FormData();
  fd.set("file", new File([bytes], name));
  const r = await fetch(BASE + path, { method: "POST", body: fd, headers: { cookie } });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

async function formPost(cookie: string, page: string, action: string, fields: Record<string, string>) {
  const fd = new FormData();
  fd.set(`$ACTION_ID_${actionId(action)}`, "");
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const r = await fetch(BASE + page, { method: "POST", body: fd, headers: { cookie }, redirect: "manual" });
  const flash = r.headers.get("set-cookie")?.match(/fv_flash=([^;]*)/)?.[1];
  return { status: r.status, location: r.headers.get("location"), flash: flash ? JSON.parse(decodeURIComponent(decodeURIComponent(flash))) : null };
}

const NOV = "from=2026-11-01&to=2026-11-30";
/** Hand-verified November figures (tests/compare.test.ts). */
const GOLDEN: Record<string, number> = {
  Matched: 2477,
  "Matched, date differs": 77,
  "Matched, split fill": 56,
  "Litres differ": 88,
  // 15 "Default Station" fills with no pump record are gaps (no station in the TMS), not "other station"
  "Missing in FMS/RPS": 53,
  "Station has no FMS/RPS export": 880,
  "Missing in TMS": 551,
  "Vehicle not tracked in TMS": 495,
};

async function exportSummary(cookie: string, query = NOV) {
  const r = await fetch(`${BASE}/api/compare/export?${query}`, { headers: { cookie } });
  const wb = new ExcelJS.Workbook();
  if (r.status === 200) await wb.xlsx.load(Buffer.from(await r.arrayBuffer()) as never);
  const summary = new Map<string, number>();
  wb.getWorksheet("Summary")?.eachRow((row) => {
    const k = row.getCell(1).value;
    const v = row.getCell(2).value;
    if (typeof k === "string" && typeof v === "number" && !summary.has(k)) summary.set(k, v);
    if (k === "Total" && !summary.has("FMS / RPS transactions")) summary.set("FMS / RPS transactions", row.getCell(4).value as number);
  });
  // Lines per result, counted from the All lines sheet (the Summary counts records, the lines view counts lines).
  const seen = new Set<string>();
  wb.getWorksheet("All lines")?.eachRow((row, i) => {
    const k = row.getCell(1).value;
    if (i === 1 || typeof k !== "string") return;
    if (!seen.has(k)) { seen.add(k); summary.set(k, 0); }
    summary.set(k, summary.get(k)! + 1);
  });
  return { status: r.status, wb, summary };
}

const tmsCount = async () => (await db.query(`SELECT count(*)::int n FROM "TmsRecord"`)).rows[0].n as number;

async function main() {
  await db.connect();
  const admin = await session("e2e-admin", "Admin");
  const viewer = await session("e2e-viewer", "Viewer");
  const validator = await session("e2e-validator", "Validator");
  // Invoices are confirmed by the PDF text checks alone here (no AI in a test run).
  await db.query(
    `INSERT INTO "Setting"(key, value, "updatedAt") VALUES ('ocr', '{"crossCheckEnabled": false}', now())
     ON CONFLICT (key) DO UPDATE SET value = "Setting".value || '{"crossCheckEnabled": false}'::jsonb`,
  );

  /* ---------------- Empty state and permissions ---------------- */
  const empty = await fetch(BASE + "/", { headers: { cookie: admin } });
  const emptyHtml = await empty.text();
  check(empty.status === 200 && emptyHtml.includes("Missing: TMS export, FMS / RPS exports"), "comparison page renders before any import and says what is missing");
  const vUp = await upload(viewer, "/api/imports/transactions", "x.csv", new TextEncoder().encode("a,b\n1,2\n"));
  check(vUp.status === 403, `viewer cannot upload (${vUp.status})`);

  /* ---------------- TMS import ---------------- */
  const tmsName = readdirSync(join(SAMPLE, "TMS")).filter((f) => f.endsWith(".csv")).sort().at(-1)!;
  const tmsBytes = new Uint8Array(readFileSync(join(SAMPLE, "TMS", tmsName)));
  const t1 = await upload(validator, "/api/imports/transactions", tmsName, tmsBytes);
  check(t1.status === 200 && t1.body.ok === true && t1.body.profileCode === "TMS", `TMS export recognised and imported: ${t1.body.inserted} fills ${t1.body.from} -> ${t1.body.to}`);
  check(t1.body.inserted === 8646 && (await tmsCount()) === 8646, "all 8,646 TMS fills stored");
  // "Default Station" is the TMS placeholder for "no station picked": no place, so no site.
  const NEW_STATIONS = ["Britstown Quest [BRQ]", "Hanover [HAN]", "Izusa Depo", "Kalagadi Bowser", "Markman Astron [MAS]", "Postmansburg Vision Petroleim [PVP]", "Quattro Coligny", "Quattro Klerksdorp", "TFN Vryburg"];
  check(t1.body.newSites === NEW_STATIONS.length, `the import reports ${t1.body.newSites} TMS stations no site covered, each now a new site`);
  const tmsSites = (await db.query(`SELECT name, "tmsStationNames", "needsSetup", "supplierId" FROM "Site" WHERE "discoveredFrom" LIKE 'TMS station%' ORDER BY name`)).rows;
  check(JSON.stringify(tmsSites.map((r) => r.name)) === JSON.stringify(NEW_STATIONS) && tmsSites.every((r) => r.needsSetup && r.supplierId === "UNASSIGNED" && r.tmsStationNames.length === 1), "new sites for Izusa Depo, Hanover, … but none for Default Station (needs set-up, no supplier yet)");
  const t2 = await upload(validator, "/api/imports/transactions", tmsName, tmsBytes);
  check(t2.body.ok === false && JSON.stringify(t2.body.issues).includes("FILE_ALREADY_IMPORTED"), "the same TMS file again is refused while its fills are current");

  /* ---------------- FMS / RPS imports (weekly and month exports overlap) ---------------- */
  const csvDir = join(SAMPLE, "application_export");
  for (const f of readdirSync(csvDir).filter((x) => x.endsWith(".csv")).sort()) {
    const r = await upload(validator, "/api/imports/transactions", f, new Uint8Array(readFileSync(join(csvDir, f))));
    check(r.status === 200 && r.body.ok === true, `import ${f}: ${r.body.profileCode} ${r.body.fleetGroup} new=${r.body.inserted} already=${r.body.alreadyImported} skipped=${r.body.skipped}`);
    if (!r.body.ok) console.log("      ", JSON.stringify(r.body.issues).slice(0, 600));
    if (f.startsWith("FMS") && f.includes("NOV-DEC")) check(r.body.skipped === (f.includes("QUADS") ? 5 : 4), `${f}: account payment rows skipped as not fuel`);
  }
  const dealParty = (await db.query(`SELECT s.id, s."needsSetup", s."supplierId", r."profileCode", r."depotValue" FROM "Site" s JOIN "MappingRule" r ON r."siteId" = s.id WHERE s."discoveredFrom" = 'RPS depot "Deal Party PE"'`)).rows;
  check(dealParty.length === 1 && dealParty[0].needsSetup && dealParty[0].depotValue === "Deal Party PE", "new RPS depot Deal Party PE got a site and a depot mapping automatically");
  const dpSiteId = dealParty[0]?.id as string;
  const discoverAudits = (await db.query(`SELECT count(*)::int n FROM "AuditLog" WHERE action='SITE_DISCOVERED'`)).rows[0].n;
  check(discoverAudits === NEW_STATIONS.length + 1, `each new site is in the audit log (${discoverAudits}); importing again creates no second site`);
  const txTotal = (await db.query(`SELECT count(*)::int n FROM "FuelTransaction"`)).rows[0].n;
  check(txTotal === 3964, `overlapping exports stored once: ${txTotal} transactions`);

  /* ---------------- Invoices ---------------- */
  const pdfDir = join(SAMPLE, "invoices");
  for (const f of readdirSync(pdfDir).filter((x) => x.endsWith(".pdf")).sort()) {
    const r = await upload(validator, "/api/imports/invoices", f, new Uint8Array(readFileSync(join(pdfDir, f))));
    check(r.status === 200, `upload ${f}`);
  }
  // Supplier re-issues: keep the latest upload of each number (as a reviewer would after checking).
  const conflicts = (await db.query(`SELECT DISTINCT ON (number) id, number FROM "Invoice" WHERE "reviewStatus"='PENDING' ORDER BY number, "createdAt" DESC`)).rows as { id: string; number: string }[];
  for (const c of conflicts) {
    const r = await formPost(validator, `/invoices/${c.id}`, "reviewInvoiceAction", { id: c.id, action: "SUPERSEDE_OTHERS", note: "Supplier re-issued; latest version is correct" });
    check(r.flash?.type === "ok", `${c.number}: latest re-issued version kept`);
  }
  const inv = (await db.query(`SELECT "reviewStatus", count(*)::int n FROM "Invoice" GROUP BY 1 ORDER BY 1`)).rows;
  console.log("      invoices:", inv.map((x) => `${x.reviewStatus}=${x.n}`).join(" "));
  check(!inv.some((x) => x.reviewStatus === "PENDING"), "no invoice left pending");

  /* ---------------- The comparison: pages ---------------- */
  for (const v of ["overview", "checks", "lines", "invoices", "vehicles", "vehicle&q=DFW514NC"]) {
    const r = await fetch(`${BASE}/?${NOV}&view=${v}`, { headers: { cookie: viewer } });
    const html = await r.text();
    check(r.status === 200 && html.includes(">Comparison</h1>") && !html.includes("Self-check failed"), `viewer sees the ${v} view, self-checks pass`);
    if (v === "overview") {
      check(html.includes("Deal Party PE") && html.includes(">new site<") && !html.includes(">no site<"), "Deal Party PE is compared as a new site (nothing unmapped)");
      check(html.includes("10 new sites to set up"), "the comparison says which new sites need completing");
      check(html.includes("Middelburg Truckstop"), "Middelburg on FMS (to 20/11) and RPS (from 20/11) both shown");
    }
  }
  /* ---------------- Checks: fills that cannot be right as recorded ---------------- */
  const ck = await (await fetch(`${BASE}/?${NOV}&view=checks`, { headers: { cookie: viewer } })).text();
  check(ck.includes("4 TMS fills at 3 stations in 4 min") && ck.includes("3 TMS fills (637.00 L) have no pump record."), "checks: DFW514NC 1 Nov, 4 TMS fills at 3 stations in 4 minutes, 3 of them (637 L) not at the pump");
  check(ck.includes("2 pump fills at 2 depots in 45 min") || ck.includes("3 pump fills at 2 depots in 75 min"), "checks: DFT329NC pumped at Middelburg, then Markman Ranger Road 45 minutes later");
  const tl = await (await fetch(`${BASE}/?${NOV}&view=vehicle&q=DFW514NC&day=2026-11-01`, { headers: { cookie: viewer } })).text();
  check(tl.includes("4 TMS fills at 3 stations in 4 min") && tl.includes("Markman Ranger Road") && tl.includes("444.00"), "vehicle timeline shows the check with the one pump fill (444 L, Markman Ranger Road)");

  const filtered = await fetch(`${BASE}/?${NOV}&view=lines&status=LITRES_DIFFER&q=DCK775NC`, { headers: { cookie: viewer } });
  check(filtered.status === 200 && (await filtered.text()).includes("DCK775NC"), "lines filter by result and registration");

  /* ---------------- The previous workflow is gone ---------------- */
  for (const p of ["/batches", "/batches/new", "/assist", "/api/reports/export"]) {
    const r = await fetch(BASE + p, { headers: { cookie: admin }, redirect: "manual" });
    check(r.status === 404, `${p} no longer exists (${r.status})`);
  }
  const tables = (await db.query(`SELECT count(*)::int n FROM information_schema.tables WHERE table_name IN ('ValidationBatch','BatchMatch','BatchTransaction','BatchException','AiSuggestion')`)).rows[0].n;
  check(tables === 0, "batch and AI-suggestion tables removed");
  const perms = (await db.query(`SELECT count(*)::int n FROM "Role" WHERE permissions && ARRAY['batches.run','batches.approve','exceptions.resolve']`)).rows[0].n;
  check(perms === 0, "no role keeps a batch permission");

  /* ---------------- The comparison: export equals the verified figures ---------------- */
  const vExp = await fetch(`${BASE}/api/compare/export?${NOV}`, { headers: { cookie: viewer } });
  check(vExp.status === 403, "viewer cannot export");
  const e1 = await exportSummary(validator);
  const CHECKS_GOLDEN: Record<string, number> = { "TMS: stations minutes apart": 21, "Pump: depots minutes apart": 1, "TMS: same fill twice": 2, "TMS: odometer went down": 1 };
  for (const [k, want] of Object.entries(CHECKS_GOLDEN)) check(e1.summary.get(k) === want, `Excel summary, ${k}: ${e1.summary.get(k)} (verified ${want})`);
  check(e1.wb.getWorksheet("Checks")!.rowCount === 1 + 25, `Checks sheet has one row per check (${e1.wb.getWorksheet("Checks")!.rowCount - 1})`);
  check(e1.status === 200, "export Excel");
  check(["Summary", "Day by day", "Gaps", "All lines", "Invoice groups", "Vehicles", "TMS stations", "Fuel split", "FMS-RPS depots"].every((n) => e1.wb.getWorksheet(n)), `sheets: ${e1.wb.worksheets.map((w) => w.name).join(", ")}`);
  check(e1.summary.get("TMS fills") === 3631 && e1.summary.get("FMS / RPS transactions") === 3800, `November: ${e1.summary.get("TMS fills")} TMS fills, ${e1.summary.get("FMS / RPS transactions")} pump transactions`);
  for (const [label, want] of Object.entries(GOLDEN)) check(e1.summary.get(label) === want, `${label}: ${e1.summary.get(label)} (verified ${want})`);
  const lines = e1.wb.getWorksheet("All lines")!.rowCount - 1;
  check(lines === Object.values(GOLDEN).reduce((a, b) => a + b, 0), `All lines sheet has one row per line (${lines})`);
  const groups = e1.wb.getWorksheet("Invoice groups")!;
  let markman18 = "";
  groups.eachRow((row) => {
    if (row.getCell(9).value === "INV0036970") markman18 = `${row.getCell(1).value} ${row.getCell(13).value}`;
  });
  check(markman18 === "Litres differ -300", `Markman Subcontractors 18/11 (INV0036970) billed 300 L short: ${markman18}`);

  /* ---------------- A period past the end of the TMS data: only the days both sides cover are compared ---------------- */
  const past = await fetch(`${BASE}/?from=2026-11-01&to=2026-12-01`, { headers: { cookie: viewer } });
  const pastHtml = await past.text();
  check(pastHtml.includes("Compared 2026-11-01 to 2026-11-30 (TMS ends 2026-11-30)"), "asking for 01/11–01/12 compares 01/11–30/11 and says why (TMS ends 30/11)");
  const ePast = await exportSummary(validator, "from=2026-11-01&to=2026-12-01");
  check(Object.entries(GOLDEN).every(([k, v]) => ePast.summary.get(k) === v), "…so 1 December pump fills are not reported as missing in TMS (figures equal November's)");
  check(pastHtml.includes("No invoices loaded for the day"), "days with no invoices loaded are not called uninvoiced");

  /* ---------------- A corrected TMS export replaces the fills for its dates ---------------- */
  const text = new TextDecoder().decode(tmsBytes).replace(/^﻿/, "");
  const all = text.split(/\r?\n/).filter((l) => l.trim());
  const nov = all.slice(1).filter((l) => l.split(",")[5]?.startsWith('"2026-11'));
  const corrected = [all[0]!, ...nov.slice(0, -1)].join("\r\n");
  const c1 = await upload(validator, "/api/imports/transactions", "DieselSummaryTMS-corrected.csv", new TextEncoder().encode(corrected));
  check(c1.body.ok === true && c1.body.replaced === 3631 && c1.body.inserted === 3630, `corrected November export replaced ${c1.body.replaced} fills with ${c1.body.inserted}`);
  check((await tmsCount()) === 8645, "September and October untouched; nothing counted twice");
  const e2 = await exportSummary(validator);
  check(e2.summary.get("TMS fills") === 3630, `comparison uses the corrected fills (${e2.summary.get("TMS fills")})`);
  const restore = await upload(validator, "/api/imports/transactions", tmsName, tmsBytes);
  check(restore.body.ok === true && (await tmsCount()) === 8646, "re-importing the original file restores its fills");
  const e3 = await exportSummary(validator);
  check(Object.entries(GOLDEN).every(([k, v]) => e3.summary.get(k) === v), "after the restore the comparison equals the verified figures again");
  const tmsFile = (await db.query(`SELECT id FROM "ImportFile" WHERE kind='TMS' ORDER BY "uploadedAt" DESC LIMIT 1`)).rows[0].id;
  const detail = await fetch(`${BASE}/imports/${tmsFile}`, { headers: { cookie: viewer } });
  check(detail.status === 200, "TMS import detail page");

  /* ---------------- Settings change the comparison ---------------- */
  const s1 = await formPost(admin, "/settings", "saveSettingsAction", { _key: "comparison", litreTolerance: "0", dateWindowDays: "1", maxSplitParts: "3" });
  check(s1.flash?.type === "ok", "comparison tolerance set to 0 L");
  const e4 = await exportSummary(validator);
  check((e4.summary.get("Matched") ?? 0) < GOLDEN.Matched!, `with 0 L tolerance fewer exact matches (${e4.summary.get("Matched")})`);
  await formPost(admin, "/settings", "saveSettingsAction", { _key: "comparison", litreTolerance: "1", dateWindowDays: "1", maxSplitParts: "3" });
  const e5 = await exportSummary(validator);
  check(e5.summary.get("Matched") === GOLDEN.Matched, "tolerance back to 1 L gives the verified figures");

  /* ---------------- Station names are reference data ---------------- */
  const site = (await db.query(`SELECT * FROM "Site" WHERE id='MIDDELBURG'`)).rows[0];
  check(JSON.stringify(site.tmsStationNames) === JSON.stringify(["JBM Middelburg [JBMM]"]), "seeded TMS station name for Middelburg");
  const mapping = (await db.query(`SELECT "siteId" FROM "MappingRule" WHERE "profileCode"='FMS' AND "depotValue"='Middelburg Truckstop'`)).rows[0];
  check(mapping?.siteId === "MIDDELBURG", "FMS Middelburg Truckstop mapped to the Middelburg site");

  /* ---------------- New sites: every fill is accounted for, completing / merging them ---------------- */
  let dpRow = "";
  e1.wb.getWorksheet("FMS-RPS depots")!.eachRow((row) => {
    if ((row.values as unknown[]).some((v) => String(v).includes("Deal Party PE"))) dpRow = (row.values as unknown[]).filter((v) => v !== undefined).join(" | ");
  });
  check(dpRow !== "", `Deal Party PE is in the depot sheet: ${dpRow.slice(0, 160)}`);
  const ref = await fetch(`${BASE}/reference?tab=sites`, { headers: { cookie: admin } });
  const refHtml = await ref.text();
  check(ref.status === 200 && refHtml.includes(">New<") && refHtml.includes("or merge into") && refHtml.includes("Same place as"), "Reference data → Sites shows the new sites with complete / merge");
  const izusa = (await db.query(`SELECT id FROM "Site" WHERE name='Izusa Depo'`)).rows[0].id as string;
  const save = await formPost(admin, "/reference", "saveSiteAction", { id: izusa, name: "Izusa Depo", supplierId: "UNASSIGNED", invoiceReferenceTokens: "", invoiceDescriptionTokens: "", tmsStationNames: "Izusa Depo", active: "on" });
  check(save.flash?.type === "ok" && (await db.query(`SELECT "needsSetup" FROM "Site" WHERE id=$1`, [izusa])).rows[0].needsSetup === false, "saving a new site marks it as completed");
  const merge = await formPost(admin, "/reference", "mergeSiteAction", { id: dpSiteId, intoId: "PE_KATANGA" });
  const moved = (await db.query(`SELECT "siteId" FROM "MappingRule" WHERE "depotValue"='Deal Party PE'`)).rows;
  const gone = (await db.query(`SELECT count(*)::int n FROM "Site" WHERE id=$1`, [dpSiteId])).rows[0].n;
  check(merge.flash?.type === "ok" && moved.length === 1 && moved[0].siteId === "PE_KATANGA" && gone === 0, "merging a new site into an existing one moves its depot and removes it");
  const after = await fetch(`${BASE}/?${NOV}`, { headers: { cookie: viewer } });
  const afterHtml = await after.text();
  check(after.status === 200 && afterHtml.includes("8 new sites to set up") && !afterHtml.includes("Self-check failed"), "after completing one and merging one, 8 new sites remain; self-checks pass");
  const e6 = await exportSummary(validator);
  check(Object.entries(GOLDEN).every(([k, v]) => e6.summary.get(k) === v), "the TMS comparison is unchanged by the merge (Deal Party fills are vehicles the TMS does not track)");

  /* ---------------- Subcontractor orders (TMS diesel order export) ---------------- */
  const ordDir = join(SAMPLE, "TMS_Subbies");
  const ordFiles = readdirSync(ordDir).filter((f) => f.endsWith(".csv")).sort();
  for (const f of ordFiles) {
    const r = await upload(validator, "/api/imports/transactions", f, new Uint8Array(readFileSync(join(ordDir, f))));
    check(r.status === 200 && r.body.ok === true && r.body.profileCode === "TMS_ORDERS", `order export ${f} recognised and imported: saved=${r.body.inserted} replaced=${r.body.replaced} already filled=${r.body.skipped}`);
  }
  const ordCount = (await db.query(`SELECT count(*)::int n, count("transactionRef")::int f FROM "TmsRecord" WHERE kind='SUBCONTRACTOR'`)).rows[0];
  check(ordCount.n === 379 && ordCount.f === 302, `379 order records stored, 302 of them filled (${ordCount.n}, ${ordCount.f})`);
  check((await tmsCount()) === 8646 + 379 && (await db.query(`SELECT count(*)::int n FROM "TmsRecord" WHERE kind='FLEET'`)).rows[0].n === 8646, "the diesel-summary fills are untouched by the order imports");
  const again = await upload(validator, "/api/imports/transactions", ordFiles[0]!, new Uint8Array(readFileSync(join(ordDir, ordFiles[0]!))));
  check(again.body.ok === false && JSON.stringify(again.body.issues).includes("FILE_ALREADY_IMPORTED"), "the same order export again is refused");
  const oHtml = await (await fetch(`${BASE}/?${NOV}`, { headers: { cookie: viewer } })).text();
  check(oHtml.includes("Subcontractors (TMS orders)") && oHtml.includes("Love Investments") && oHtml.includes("Order not filled") && !oHtml.includes("Self-check failed"), "the comparison shows the subcontractor orders; self-checks pass");
  const oLines = await (await fetch(`${BASE}/?${NOV}&view=lines&status=orders&q=JHY835EC`, { headers: { cookie: viewer } })).text();
  check(oLines.includes("LCR TRADING") && oLines.includes("Missing in FMS/RPS"), "lines filter: subcontractor orders, with the order fills missing from the exports");
  const e7 = await exportSummary(validator);
  const ORDERS_GOLDEN: Record<string, number> = { ...GOLDEN, Matched: 2720, "Missing in FMS/RPS": 60, "Missing in TMS": 583, "Vehicle not tracked in TMS": 220, "Order not filled": 66 };
  for (const [label, want] of Object.entries(ORDERS_GOLDEN)) check(e7.summary.get(label) === want, `with orders, ${label}: ${e7.summary.get(label)} (verified ${want})`);
  check(e7.summary.get("TMS fills") === 3631 && e7.summary.get("TMS subcontractor orders") === 316, `TMS fills ${e7.summary.get("TMS fills")}, subcontractor orders ${e7.summary.get("TMS subcontractor orders")}`);
  let subsSplit = "";
  e7.wb.getWorksheet("Fuel split")!.eachRow((row) => {
    if (row.getCell(1).value === "Subcontractors") subsSplit = `${row.getCell(2).value} ${row.getCell(3).value}`;
  });
  check(subsSplit === "240 115890.33", `fuel split: Subcontractors ${subsSplit} (subcontractor fills on the Combined account move there)`);
  check(!!e7.wb.getWorksheet("Orders by subcontractor") && !!e7.wb.getWorksheet("Subcontractor fuel"), "Excel has the subcontractor sheets");

  /* ---------------- Reports ---------------- */
  const rPage = await fetch(`${BASE}/reports?${NOV}`, { headers: { cookie: viewer } });
  const rHtml = await rPage.text();
  check(rPage.status === 200 && rHtml.includes("Invoice reconciliation") && rHtml.includes("Your role cannot download reports") && !rHtml.includes("Self-check failed"), "reports page lists the reports (viewer: no downloads)");
  check((await fetch(`${BASE}/api/reports/gaps?${NOV}`, { headers: { cookie: viewer } })).status === 403, "viewer cannot download a report");
  check((await fetch(`${BASE}/api/reports/nonsense?${NOV}`, { headers: { cookie: validator } })).status === 404, "unknown report is 404");
  const SHEETS: Record<string, string[]> = {
    full: ["Summary", "Data", "Exceptions", "Pump transactions", "By site", "Invoices", "Fuel split by site", "Subcontractor fuel"],
    gaps: ["Summary", "Gaps", "Checks", "Invoice gaps", "Exceptions", "Data"],
    invoices: ["Summary", "By site", "Invoices", "Invoice groups", "Exceptions", "Data"],
    split: ["Summary", "Fuel split by site", "Transactions", "Data"],
    subcontractors: ["Summary", "Subcontractor fuel", "Orders by subcontractor", "Order lines", "Data"],
    vehicles: ["Summary", "Vehicles", "Lines by vehicle", "Checks", "Data"],
  };
  for (const [kind, sheets] of Object.entries(SHEETS)) {
    const r = await fetch(`${BASE}/api/reports/${kind}?${NOV}`, { headers: { cookie: validator } });
    const wb = new ExcelJS.Workbook();
    if (r.status === 200) await wb.xlsx.load(Buffer.from(await r.arrayBuffer()) as never);
    const passed = String(wb.getWorksheet("Summary")?.getCell("A4").value ?? "").startsWith("Self-check passed");
    check(r.status === 200 && sheets.every((n) => wb.getWorksheet(n)) && passed, `report ${kind}: ${wb.worksheets.map((w) => `${w.name}(${w.rowCount})`).join(" ")}`);
  }
  const tx = (await (async () => { const r = await fetch(`${BASE}/api/reports/split?${NOV}`, { headers: { cookie: validator } }); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await r.arrayBuffer()) as never); return wb.getWorksheet("Transactions")!.rowCount - 1; })());
  check(tx === 3800, `fuel split report lists every November pump transaction (${tx})`);
  const ordFile = (await db.query(`SELECT id FROM "ImportFile" WHERE "profileCode"='TMS_ORDERS' ORDER BY "uploadedAt" LIMIT 1`)).rows[0].id;
  const oDetail = await fetch(`${BASE}/imports/${ordFile}`, { headers: { cookie: viewer } });
  check(oDetail.status === 200 && (await oDetail.text()).includes("TMS order export"), "order import detail page");

  const audits = (await db.query(`SELECT action, count(*)::int n FROM "AuditLog" GROUP BY 1 ORDER BY 1`)).rows;
  console.log("      audit:", audits.map((a) => `${a.action}=${a.n}`).join(" "));
  check(["IMPORT_TMS", "IMPORT_TMS_RESTORED", "COMPARISON_EXPORTED", "REPORT_EXPORTED", "SETTINGS_CHANGED", "SITE_DISCOVERED", "SITE_MERGED", "SITE_UPDATED"].every((a) => audits.some((x) => x.action === a)), "audit log records TMS imports, restore, exports and settings");

  await db.end();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
