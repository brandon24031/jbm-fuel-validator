/**
 * End-to-end smoke test over HTTP against a running app and a THROWAWAY database.
 *
 *   DATABASE_URL=<e2e db> BASE_URL=http://127.0.0.1:3092 npx tsx scripts/e2e-smoke.ts
 *
 * Creates test users and sessions directly in the database, then uses the app
 * exactly as a browser would: uploads, server-action form posts, exports.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import ExcelJS from "exceljs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3092";
const DB = process.env.DATABASE_URL!;
if (!/_e2e\b/.test(DB)) throw new Error("Refusing to run: DATABASE_URL must point at an *_e2e database");
const db = new pg.Client({ connectionString: DB });
const manifest = JSON.parse(readFileSync(".next/server/server-reference-manifest.json", "utf8")) as { node: Record<string, { exportedName: string }> };
const actionId = (name: string) => Object.entries(manifest.node).find(([, v]) => v.exportedName === name)![0];

let failures = 0;
function check(cond: unknown, what: string) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${what}`);
  if (!cond) failures++;
}

async function session(username: string, roleName: string): Promise<string> {
  const role = (await db.query("SELECT id FROM \"Role\" WHERE name=$1", [roleName])).rows[0];
  const id = "e2e_" + username;
  await db.query(
    `INSERT INTO "User"(id, username, "displayName", "passwordHash", "roleId", "mustChangePassword", "updatedAt") VALUES ($1,$2,$2,'x',$3,false,now())
     ON CONFLICT (username) DO UPDATE SET "roleId"=$3`,
    [id, username, role.id],
  );
  const token = randomBytes(32).toString("base64url");
  await db.query(`INSERT INTO "Session"(id, "userId", "expiresAt") VALUES ($1, $2, now() + interval '1 hour')`, [createHash("sha256").update(token).digest("hex"), id]);
  return `fv_session=${token}`;
}

async function upload(cookie: string, path: string, file: string) {
  const fd = new FormData();
  fd.set("file", new File([readFileSync(file)], file.split(/[\\/]/).pop()!));
  const r = await fetch(BASE + path, { method: "POST", body: fd, headers: { cookie } });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

/** Submit a server-action form the way a browser does without JavaScript. */
async function formPost(cookie: string, page: string, action: string, fields: Record<string, string | string[]>) {
  const fd = new FormData();
  fd.set(`$ACTION_ID_${actionId(action)}`, "");
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) fd.append(k, x);
  const r = await fetch(BASE + page, { method: "POST", body: fd, headers: { cookie }, redirect: "manual" });
  const flash = r.headers.get("set-cookie")?.match(/fv_flash=([^;]*)/)?.[1];
  return { status: r.status, location: r.headers.get("location"), flash: flash ? JSON.parse(decodeURIComponent(decodeURIComponent(flash))) : null };
}

async function fetchLogin(username: string, password: string) {
  const fd = new FormData();
  fd.set(`$ACTION_ID_${actionId("loginAction")}`, "");
  fd.set("username", username);
  fd.set("password", password);
  const r = await fetch(BASE + "/login", { method: "POST", body: fd, redirect: "manual" });
  return { location: r.headers.get("location"), cookie: r.headers.get("set-cookie")?.match(/fv_session=[^;]+/)?.[0] };
}

async function main() {
  await db.connect();
  const admin = await session("e2e-admin", "Admin");
  const viewer = await session("e2e-viewer", "Viewer");
  const validator = await session("e2e-validator", "Validator");

  // Real sign-in with a password: lockout, wrong password, forced change
  const pw = "E2e-Passw0rd-1";
  await db.query(`UPDATE "User" SET "passwordHash"=$1, "mustChangePassword"=true WHERE username='e2e-validator'`, [await (await import("@node-rs/argon2")).hash(pw)]);
  const bad = await formPost("", "/login", "loginAction", { username: "e2e-validator", password: "wrong" });
  check(bad.location === "/login" && bad.flash?.type === "error", `wrong password refused: "${bad.flash?.message}"`);
  const good = await fetchLogin("e2e-validator", pw);
  check(good.location === "/account/password" && !!good.cookie, "correct password signs in and forces a password change");
  const blocked = await fetch(BASE + "/imports", { headers: { cookie: good.cookie! }, redirect: "manual" });
  check(blocked.status === 307 && blocked.headers.get("location")?.includes("/account/password"), "nothing else is reachable until the password is changed");
  const changed = await formPost(good.cookie!, "/account/password", "changePasswordAction", { current: pw, next: pw + "x", confirm: pw + "x" });
  check(changed.location === "/" && changed.flash?.type === "ok", "password changed");
  const unblocked = await fetch(BASE + "/imports", { headers: { cookie: good.cookie! }, redirect: "manual" });
  check(unblocked.status === 200, "after the change the user can work");

  // Pages render
  for (const p of ["/", "/imports", "/invoices", "/batches", "/batches/new", "/settings", "/reference", "/reference?tab=split", "/reference?tab=mappings", "/reference?tab=profiles", "/users", "/audit"]) {
    const r = await fetch(BASE + p, { headers: { cookie: admin }, redirect: "manual" });
    check(r.status === 200, `admin GET ${p} -> ${r.status}`);
  }
  const anon = await fetch(BASE + "/", { redirect: "manual" });
  check(anon.status === 307 && anon.headers.get("location")?.includes("/login"), "signed-out user is sent to /login");

  // RBAC
  const vSettings = await fetch(BASE + "/settings", { headers: { cookie: viewer }, redirect: "manual" });
  check(vSettings.status === 307 && vSettings.headers.get("location")?.includes("denied"), "viewer cannot open settings");
  const csvDir = "sample_data/application_export";
  const csvs = readdirSync(csvDir).map((f) => join(csvDir, f));
  const vUp = await upload(viewer, "/api/imports/transactions", csvs[0]!);
  check(vUp.status === 403, `viewer upload refused (${vUp.status})`);

  // Transaction imports
  for (const f of csvs) {
    const r = await upload(validator, "/api/imports/transactions", f);
    check(r.status === 200 && r.body.ok === true, `import ${f.split(/[\\/]/).pop()}: ok=${r.body.ok} new=${r.body.inserted} profile=${r.body.profileCode} group=${r.body.fleetGroup}`);
    if (!r.body.ok) console.log(JSON.stringify(r.body.issues).slice(0, 800));
  }
  const again = await upload(validator, "/api/imports/transactions", csvs[0]!);
  check(again.body.ok === false && JSON.stringify(again.body.issues).includes("FILE_ALREADY_IMPORTED"), "re-uploading the same export is refused");

  // Invoice imports
  const pdfDir = "sample_data/invoices";
  for (const f of readdirSync(pdfDir).map((x) => join(pdfDir, x))) {
    const r = await upload(validator, "/api/imports/invoices", f);
    const created = (r.body.created as { status: string }[] | undefined) ?? [];
    console.log(`      ${f.split(/[\\/]/).pop()}: ok=${r.body.ok} pages=${r.body.pages} created=${created.length} (${created.filter((c) => c.status === "CONFIRMED").length} auto-confirmed) identical=${(r.body.identicalAlreadyStored as string[] | undefined)?.length ?? 0} failedPages=${(r.body.failedPages as unknown[] | undefined)?.length ?? 0} ${r.body.message ?? ""}`);
    check(r.status === 200, `upload ${f.split(/[\\/]/).pop()}`);
  }
  const statuses = (await db.query(`SELECT "reviewStatus", count(*)::int n FROM "Invoice" GROUP BY 1 ORDER BY 1`)).rows;
  console.log("      invoices by status:", JSON.stringify(statuses));
  const pending = (await db.query(`SELECT id, number FROM "Invoice" WHERE "reviewStatus"='PENDING' ORDER BY number, "createdAt"`)).rows as { id: string; number: string }[];
  check(pending.length > 0, `re-issued invoices held for review: ${[...new Set(pending.map((p) => p.number))].join(", ")}`);

  // A validator cannot confirm one version while others exist
  if (pending[0]) {
    const r = await formPost(validator, `/invoices/${pending[0].id}`, "reviewInvoiceAction", { id: pending[0].id, action: "CONFIRM", note: "" });
    check(r.flash?.type === "error", `confirming one version of a conflicting invoice is refused: "${r.flash?.message}"`);
  }

  // Batch for 26/11 via the server action
  const run = await formPost(validator, "/batches/new", "runBatchAction", { name: "E2E 26 Nov", from: "2026-11-26", to: "2026-11-26" });
  check(run.status === 303 && run.location?.startsWith("/batches/"), `run batch -> ${run.status} ${run.location} ${run.flash?.message ?? ""}`);
  const batchId = run.location!.split("/").pop()!;
  const b = (await db.query(`SELECT * FROM "ValidationBatch" WHERE id=$1`, [batchId])).rows[0];
  check(b?.integrityOk === true, "integrity check passed");
  const matches = (await db.query(`SELECT "siteName","accountName",status,"invoiceQuantity"::text q,"transactionLitres"::text l,"invoiceExclTotal"::text a,"expectedAmount"::text e FROM "BatchMatch" WHERE "batchId"=$1 ORDER BY "sortOrder"`, [batchId])).rows;
  for (const m of matches) console.log(`      ${m.status.padEnd(16)} ${m.siteName} / ${m.accountName}: invoiced ${m.q ?? "-"} L R${m.a ?? "-"}  transactions ${m.l} L expected R${m.e ?? "-"}`);
  check(matches.filter((m) => m.status === "MATCHED").length === 7, "7 invoice lines match exactly on 26/11");
  check(matches.some((m) => m.status === "UNINVOICED" && m.siteName.includes("Katanga")), "PE Katanga fuel flagged as having no invoice");
  const pageR = await fetch(BASE + `/batches/${batchId}?tab=matches`, { headers: { cookie: viewer } });
  check(pageR.status === 200 && (await pageR.text()).includes("MATCHED"), "viewer can see the batch result");

  // Export
  const vExp = await fetch(BASE + `/api/batches/${batchId}/export`, { headers: { cookie: viewer } });
  check(vExp.status === 403, "viewer cannot export");
  const exp = await fetch(BASE + `/api/batches/${batchId}/export?format=xlsx`, { headers: { cookie: validator } });
  check(exp.status === 200, `export xlsx -> ${exp.status}`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await exp.arrayBuffer()) as never);
  check(["Summary", "Invoice Reconciliation", "Exceptions", "Transactions", "Needs Attention"].every((n) => wb.getWorksheet(n)), `workbook sheets: ${wb.worksheets.map((w) => w.name).join(", ")}`);
  const rec = wb.getWorksheet("Invoice Reconciliation")!;
  const totalRow = rec.getRow(rec.rowCount);
  check(totalRow.getCell(1).value === "TOTAL", "reconciliation sheet ends with a TOTAL row");
  const totals = b.totals as { invoicedExclTotal: string; categorySplit: { categoryId: string; litres: string; amount: string }[]; transactionLitres: string; expectedAmount: string };
  check(String(totalRow.getCell(14).value) === String(Number(totals.invoicedExclTotal)), `sheet invoiced total ${totalRow.getCell(14).value} = batch ${totals.invoicedExclTotal}`);
  console.log("      fuel split:", totals.categorySplit.map((s) => `${s.categoryId} ${s.litres} L R${s.amount}`).join(" | "));
  const splitSum = totals.categorySplit.reduce((a, s) => a + BigInt(Math.round(Number(s.amount) * 10000)), 0n);
  check(splitSum === BigInt(Math.round(Number(totals.expectedAmount) * 10000)), "fuel split amounts add up to the expected amount exactly");
  const csv = await fetch(BASE + `/api/batches/${batchId}/export?format=csv`, { headers: { cookie: validator } });
  check(csv.status === 200 && (await csv.text()).split("\n").length > 8, "export csv");

  // Approval rules
  const self = await formPost(admin, `/batches/${batchId}`, "approveBatchAction", { id: batchId, note: "" });
  check(self.flash?.type === "error", `approval blocked while errors are open: "${self.flash?.message}"`);
  // Resolve the open error, then approve as a different user
  const open = (await db.query(`SELECT id FROM "BatchException" WHERE "batchId"=$1 AND severity='ERROR' AND resolution='OPEN'`, [batchId])).rows as { id: string }[];
  const noNote = await formPost(validator, `/batches/${batchId}`, "resolveExceptionAction", { id: open[0]!.id, batchId, resolution: "ACCEPTED", note: "" });
  check(noNote.flash?.type === "error", "resolving without a note is refused");
  for (const e of open) await formPost(validator, `/batches/${batchId}`, "resolveExceptionAction", { id: e.id, batchId, resolution: "ACCEPTED", note: "PE Katanga is billed on separate invoices" });
  const selfApprove = await formPost(validator, `/batches/${batchId}`, "approveBatchAction", { id: batchId, note: "" });
  check(selfApprove.flash?.type === "error", `validator cannot approve (no permission): "${selfApprove.flash?.message}"`);
  const approve = await formPost(admin, `/batches/${batchId}`, "approveBatchAction", { id: batchId, note: "E2E approval" });
  check(approve.flash?.type === "ok", `approved by a second user: "${approve.flash?.message}"`);
  const locked = await formPost(validator, `/batches/${batchId}`, "resolveExceptionAction", { id: open[0]!.id, batchId, resolution: "OPEN", note: "" });
  check(locked.flash?.type === "error", "approved batch is locked");

  // Supersede the re-issued invoices: keep the latest upload of each number
  const conflicts = (await db.query(`SELECT DISTINCT ON (number) id, number FROM "Invoice" WHERE "reviewStatus"='PENDING' ORDER BY number, "createdAt" DESC`)).rows as { id: string; number: string }[];
  for (const c of conflicts) {
    const r = await formPost(validator, `/invoices/${c.id}`, "reviewInvoiceAction", { id: c.id, action: "SUPERSEDE_OTHERS", note: "Supplier re-issued; latest version is correct" });
    check(r.flash?.type === "ok", `${c.number}: latest version replaces the earlier one`);
  }
  const full = await formPost(validator, "/batches/new", "runBatchAction", { name: "E2E 18-27 Nov", from: "2026-11-18", to: "2026-11-27" });
  const fullId = full.location!.split("/").pop()!;
  const fb = (await db.query(`SELECT "integrityOk", totals FROM "ValidationBatch" WHERE id=$1`, [fullId])).rows[0];
  const ft = fb.totals;
  console.log(`      full period: matched=${ft.matched} variances=${ft.variances} uninvoiced=${ft.uninvoiced} noTransactions=${ft.noTransactions} invoiced=${ft.invoicedQuantity} L, net litre variance ${ft.netLitreVariance}, net amount variance ${ft.netAmountVariance}`);
  const probs = (await db.query(`SELECT "businessDate","siteName","accountName",status,"invoiceNumber","litreVariance"::text lv, diagnostics FROM "BatchMatch" WHERE "batchId"=$1 AND status<>'MATCHED' ORDER BY "sortOrder"`, [fullId])).rows;
  for (const m of probs) console.log(`      ${m.status.padEnd(16)} ${m.businessDate} ${m.siteName} / ${m.accountName} ${m.invoiceNumber ?? ""} dL=${m.lv ?? "-"} ${(m.diagnostics as {message:string}[]).map((d) => "| " + d.message).join(" ").slice(0, 300)}`);
  check(fb.integrityOk === true, "full-period integrity check passed");

  const audits = (await db.query(`SELECT action, count(*)::int n FROM "AuditLog" GROUP BY 1 ORDER BY 1`)).rows;
  console.log("      audit:", audits.map((a) => `${a.action}=${a.n}`).join(" "));
  check(audits.some((a) => a.action === "BATCH_RUN") && audits.some((a) => a.action === "BATCH_EXPORTED"), "audit log records run and export");

  await db.end();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
