/**
 * Real-browser click-through against a running app and a THROWAWAY database (name must contain _ui_e2e).
 * Needs Chrome and the sample data; screenshots go to ./ui-shots.
 *
 *   DATABASE_URL=<.../fuel_validator_ui_e2e> SECRETS_DIR=<seed secrets dir> BASE_URL=http://127.0.0.1:3092 node scripts/ui-smoke.mjs
 */
import { chromium } from "playwright-core";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const APP = process.cwd();
const req = createRequire(APP + "/package.json");
const pg = req("pg");
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3092";
const SHOTS = join(APP, "ui-shots");
mkdirSync(SHOTS, { recursive: true });
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
if (!/_ui_e2e\b/.test(process.env.DATABASE_URL)) throw new Error("refusing: not the ui e2e database");
await db.connect();

let failures = 0;
const check = (c, what) => { console.log(`${c ? "PASS" : "FAIL"}  ${what}`); if (!c) failures++; };
const consoleErrors = [];
const serverErrors = [];

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`${page.url()} :: ${m.text()}`); });
page.on("pageerror", (e) => consoleErrors.push(`${page.url()} :: pageerror ${e.message}`));
page.on("response", (r) => { if (r.status() >= 500) serverErrors.push(`${r.status()} ${r.url()}`); });
const shot = (n) => page.screenshot({ path: join(SHOTS, `${n}.png`), fullPage: true });
const flash = async () => (await page.locator("[role=status], [role=alert]").allInnerTexts().catch(() => [])).join(" | ");

// 1. Sign in with the seeded one-time password, forced password change.
const pw = readFileSync(join(process.env.SECRETS_DIR, "app-initial-admin.txt"), "utf8").match(/password=(.*)/)[1].trim();
await page.goto(BASE + "/");
check(page.url().includes("/login"), "unauthenticated visit redirects to /login");
await shot("01-login");
await page.fill("#username", "admin");
await page.fill("#password", "wrong-password");
await page.click("button[type=submit], form button");
await page.waitForLoadState("networkidle");
check((await page.content()).includes("Invalid username or password"), "wrong password shows an error message");
await page.fill("#username", "admin");
await page.fill("#password", pw);
await page.click("form button");
await page.waitForURL(/account\/password/);
check(true, "first sign-in is forced to change password");
await shot("02-change-password");
const NEWPW = "Ui-Test-Password-2026!";
await page.fill("input[name=current]", pw);
await page.fill("input[name=next]", NEWPW);
await page.fill("input[name=confirm]", NEWPW);
await page.locator("form:has(input[name=current]) button").click();
await page.waitForURL((u) => !u.pathname.includes("/account/password"));
await shot("03-dashboard-empty");
check(new URL(page.url()).pathname === "/", `after change, lands on dashboard (at ${page.url()}; flash: ${await flash()})`);
if (new URL(page.url()).pathname !== "/") { console.log((await page.innerText("body")).slice(0, 600)); process.exit(1); }

// 2. Upload the transaction CSVs through the UI.
const CSV = join(APP, "sample_data/application_export");
const csvs = readdirSync(CSV).filter((f) => f.endsWith(".csv")).map((f) => join(CSV, f));
await page.goto(BASE + "/imports");
await page.setInputFiles("input[type=file]", csvs);
await page.getByRole("button", { name: /Import \d/ }).click();
await page.getByRole("button", { name: /Import/ }).filter({ hasNotText: "Importing" }).first().waitFor({ timeout: 120000 }).catch(() => {});
await page.waitForFunction(() => !document.body.innerText.includes("Importing…"), null, { timeout: 120000 });
await page.waitForTimeout(1000);
await shot("04-imports-after-upload");
const nTx = Number((await db.query(`SELECT count(*) FROM "FuelTransaction"`)).rows[0].count);
check(nTx > 700, `CSV upload via UI stored ${nTx} transactions`);
// duplicate upload of one file is refused
await page.setInputFiles("input[type=file]", [csvs[0]]);
await page.getByRole("button", { name: /Import 1/ }).click();
await page.waitForFunction(() => !document.body.innerText.includes("Importing…"), null, { timeout: 60000 });
await page.waitForTimeout(500);
check(/already imported/i.test(await page.innerText("body")), "re-uploading the same CSV is refused with a message");
await shot("05-imports-duplicate");

// 3. Upload the invoice PDFs.
const PDF = join(APP, "sample_data/invoices");
const pdfs = readdirSync(PDF).filter((f) => f.endsWith(".pdf")).map((f) => join(PDF, f));
await page.goto(BASE + "/invoices");
await page.setInputFiles("input[type=file]", pdfs);
await page.getByRole("button", { name: /Upload \d/ }).click();
await page.waitForFunction(() => !document.body.innerText.includes("Reading…"), null, { timeout: 180000 });
await page.waitForTimeout(1000);
await shot("06-invoices-after-upload");
const inv = (await db.query(`SELECT "reviewStatus" s, count(*)::int n FROM "Invoice" GROUP BY 1`)).rows;
console.log("      invoices:", JSON.stringify(inv));
check(inv.some((r) => r.s === "CONFIRMED" && r.n > 30), "PDF upload via UI created and auto-confirmed invoices");
check(/already|duplicate|identical/i.test(await page.innerText("body")), "duplicate PDF is reported in the UI");

// 4. Resolve the re-issued invoices in the review screen.
const pending = (await db.query(`SELECT DISTINCT ON (number) id, number FROM "Invoice" WHERE "reviewStatus"='PENDING' ORDER BY number, "createdAt" DESC`)).rows;
await page.goto(BASE + "/invoices?status=PENDING");
await shot("07-invoices-pending");
for (const [i, p] of pending.entries()) {
  await page.goto(`${BASE}/invoices/${p.id}`);
  if (i === 0) await shot("08-invoice-review");
  await page.fill("textarea[name=note]", "Supplier re-issued; latest version is correct");
  await page.getByRole("button", { name: "This version replaces the others" }).click();
  await page.waitForLoadState("networkidle");
}
const stillPending = Number((await db.query(`SELECT count(*) FROM "Invoice" WHERE "reviewStatus"='PENDING'`)).rows[0].count);
check(pending.length === 4 && stillPending === 0, `${pending.length} re-issued invoices resolved through the review screen`);

// 5. Run a batch for 26/11.
await page.goto(BASE + "/batches/new");
await page.fill("input[name=name]", "UI test 26 Nov");
await page.fill("input[name=from]", "2026-11-26");
await page.fill("input[name=to]", "2026-11-26");
await shot("09-batch-new");
await page.getByRole("button", { name: "Run batch" }).click();
await page.waitForURL(/\/batches\/(?!new$)[a-z0-9]+$/i, { timeout: 120000 });
await shot("10-batch-summary");
const batchUrl = page.url();
const b = (await db.query(`SELECT totals, "integrityOk" FROM "ValidationBatch" ORDER BY number DESC LIMIT 1`)).rows[0];
check(b.integrityOk && b.totals.matched === 7, `batch: ${b.totals.matched} matched, integrity ${b.integrityOk}`);
for (const tab of ["matches", "exceptions", "transactions"]) {
  await page.goto(`${batchUrl}?tab=${tab}`);
  await shot(`11-batch-${tab}`);
}
const body = await page.goto(`${batchUrl}?tab=matches`).then(() => page.innerText("body"));
check((body.match(/MATCHED/g) ?? []).length >= 7, "reconciliation tab shows the matched lines");

// 6. Export from the button.
await page.goto(batchUrl);
const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export Excel" }).click()]);
const xlsxPath = join(SHOTS, "export.xlsx");
await dl.saveAs(xlsxPath);
check(readFileSync(xlsxPath).subarray(0, 2).toString() === "PK", `Excel export downloads (${dl.suggestedFilename()})`);

// 7. Every other page renders.
for (const [n, path] of [["12-dashboard", "/"], ["13-imports", "/imports"], ["14-batches", "/batches"], ["15-settings", "/settings"], ["16-reference", "/reference"], ["17-users", "/users"], ["18-audit", "/audit"], ["19-invoices", "/invoices"]]) {
  const r = await page.goto(BASE + path);
  await shot(n);
  check(r.status() === 200, `${path} renders (${r.status()})`);
}
const impId = (await db.query(`SELECT id FROM "ImportFile" LIMIT 1`)).rows[0].id;
check((await page.goto(`${BASE}/imports/${impId}`)).status() === 200, "import detail renders"); await shot("20-import-detail");
const refTabs = await page.goto(BASE + "/reference").then(() => page.locator("a[href*='/reference?tab=']").evaluateAll((as) => as.map((a) => a.getAttribute("href"))));
for (const [i, h] of refTabs.entries()) { const r = await page.goto(BASE + h); await shot(`21-reference-${i}`); check(r.status() === 200, `reference tab ${h} renders`); }

// 8. Sign out.
await page.goto(BASE + "/");
await page.getByRole("button", { name: /sign out|log out/i }).click();
await page.waitForURL(/login/);
check(true, "sign out returns to login");

console.log("\nconsole errors:", consoleErrors.length ? "\n  " + consoleErrors.join("\n  ") : "none");
console.log("server 5xx:", serverErrors.length ? "\n  " + serverErrors.join("\n  ") : "none");
if (consoleErrors.length || serverErrors.length) failures++;
await browser.close(); await db.end();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
