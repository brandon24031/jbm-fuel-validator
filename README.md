# JBM Fuel Validator

Compares fuel records in three steps and reports where they match and where there are gaps:
**TMS** (the fleet's own fill records) → **FMS / RPS** pump transactions → **supplier invoices** (PDF).
The comparison is the home page; it changes no data. Also: import history, invoice review, sites added
automatically as new depots / TMS stations appear, a fuel split (Quads / Subcontractors / Combined / Own fleet)
and Excel export.

## Stack
Next.js 16 (App Router) · Prisma 7 on PostgreSQL 18 (local service `postgresql-x64-18`) · decimal.js for all
money and litres (no floating point) · pdf.js text extraction · OpenRouter AI (OCR fallback + independent cross-check of every invoice) · exceljs.

## Configuration (`.env`, not committed)
| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection for the `fuel_validator` database |
| `FILE_STORAGE_PATH` | Default folder for uploaded originals (also editable in Settings) |
| `APP_SECRET` | 32-byte base64 key used to encrypt the OpenRouter API key at rest |
| `COOKIE_SECURE` | `true` when served over HTTPS |
| `CROSSCHECK_WORKER` | `off` disables the background AI cross-check worker in this process (e.g. a dev server on the production database) |

Everything else (tolerances, rounding, lockout, OCR model, suppliers, sites, accounts, depot mappings,
contract prices, fuel categories/rules, export profiles, invoice templates) is edited in the app and audited.

## Commands
```
npm run dev            # http://127.0.0.1:3002
npm run build          # prisma generate + next build
npm start              # production server on 127.0.0.1:3002
npm test               # unit + golden reconciliation tests on the sample data
npm run typecheck
npm run db:migrate     # apply migrations (production)
npm run db:seed        # idempotent: roles, first admin, reference data
npm run audit:prod     # dependency vulnerability check
```

First admin: `npm run db:seed` creates user `admin` and writes a one-time password to
`C:\FuelValidator\secrets\app-initial-admin.txt` (admin-only ACL). It must be changed at first sign-in;
delete the file afterwards.

## Production on this server
- URL: https://autoforce.fuel-transactions.ngrok.app (its own ngrok agent; config with the authtoken lives in
  `C:\FuelValidator\secrets\ngrok.yml`, outside the repo). The app listens on 127.0.0.1:3060 only.
- `ops\Build-FuelValidator.ps1`: stops the app, npm ci, migrate deploy, build, copies static assets into
  `.next\standalone`, starts the task again.
- `ops\Start-FuelValidator.ps1`: loads `.env`, runs the standalone server + tunnel, restarts either if it exits.
  Logs: `C:\FuelValidator\logs`.
- `ops\Stop-FuelValidator.ps1`: stops the task, the app and this app's own ngrok agent (other agents untouched).
- `ops\Backup-FuelValidator.ps1`: pg_dump (verified with pg_restore --list) + mirror of stored files to
  `C:\FuelValidator\backups`, 30 days kept. Restore: `pg_restore --clean --if-exists -d <url> <dump>`.
- `ops\Install-FuelValidatorTasks.ps1`: registers the boot task and the 02:15 backup task (run once as Administrator).
- `.env` also needs `PUBLIC_HOST` (public host name, used for the server-action origin check) at build time.
  To update: `git pull`, then run `ops\Build-FuelValidator.ps1` (it stops the app, builds and starts the task again).

## End-to-end test of the comparison (v3)
`powershell -ExecutionPolicy Bypass -File scripts\Run-E2E-Compare.ps1` wipes and rebuilds the throwaway
`fuel_validator_e2e` database (same server and role as .env), builds this working copy into
`%TEMP%\fv-e2e-compare\app` (never the repo's .next, which production serves), starts it on 127.0.0.1:3092 and
runs `scripts/e2e-compare.ts`: TMS + all FMS/RPS exports + invoices uploaded over HTTP, the November comparison
checked against the hand-verified figures through the pages and the Excel export, a corrected TMS export replacing
and then restoring fills, new sites created / completed / merged, a tolerance change, permissions, the audit trail,
the subcontractor order exports (linking, fuel split, Subcontractors sheet), and that the previous workflow
(batches, batch reports, AI suggestions) is gone.

## The comparison (v3, home page)
Pick a period. One upload box (Imports) takes all three CSV exports; a TMS diesel summary is recognised by its
columns. Overlapping FMS/RPS exports (a month export after a weekly one) are fine: transactions already stored with
the same values are skipped. Account payments in the FMS export ("Payment" in the Depot column) are skipped as not fuel.
Middelburg moved from FMS ("Middelburg Truckstop") to RPS ("Middelburg") on 20/11/2026; both map to the Middelburg site. A TMS import **replaces** the TMS fills already stored for the dates it covers (the TMS is the master and
fills are corrected there), so a corrected export can simply be imported again.

**Step 1: TMS ↔ FMS/RPS**, per vehicle (registration, letters and digits only). Each record ends up in exactly one line:

| Result | Meaning |
|---|---|
| Matched | same day, litres within the tolerance (default 1 L: the TMS often rounds, 400 against 400.27 pumped) |
| Matched, date differs | litres within the tolerance, dates up to N days apart (default 1) |
| Matched, split fill | one fill = 2..3 records on the other side, totals within the tolerance |
| Litres differ *(gap)* | same vehicle, same day, litres further apart than the tolerance |
| Missing in FMS/RPS *(gap)* | TMS fill at a station that is an FMS/RPS site, or with no station ("Default Station", blank), no pump record |
| Missing in TMS *(gap)* | pump record for a vehicle the TMS tracks, no TMS fill |
| Station has no FMS/RPS export | TMS fill at a station no FMS/RPS export covers (e.g. Izusa Depo): not compared |
| Vehicle not tracked in TMS | pump record for a vehicle the TMS never records (equipment, bowsers): not compared |
| Order not filled | subcontractor order with no fill: not compared |

Only the days the TMS and every FMS/RPS export (FMS, RPS) have data for are compared: asking for 01/11–01/12 when the TMS ends on
30/11 compares 01/11–30/11 and says so (otherwise every pump fill of 01/12 would look missing in TMS). The overview
shows each step as one table in which every record of the period is in exactly one row, so the rows add up to the
totals. At the invoice step a day outside the loaded invoices (first to last confirmed invoice date) is *No invoices
loaded for the day*, never *Not invoiced*; invoiced − dispensed is shown for the invoiced groups only.

The TMS station is not used to match (drivers sometimes pick the wrong one); a matched line whose station is not the
pump's site is flagged. "Default Station" is the TMS placeholder for no station picked: never a site, and such a
fill with no pump record is a gap. A pump fill missing in the TMS next to an unfilled order of the same vehicle (within
the date window) is flagged on both lines, never linked. Which TMS station is which site: Reference data → Sites → *TMS station names*. Tolerance,
days apart and split size: Settings → Comparison.

**Subcontractor orders (TMS diesel order export).** Subcontractors fill on our FMS / RPS accounts (Subcontractors
and Combined) against a diesel order in the TMS. The order export (`export.csv`, recognised by its columns, same upload
box) is a second kind of TMS record:
- a filled order is linked to the pump record by the transaction the TMS recorded on it (`TXN-017165` = RPS 017165,
  `2323811` = FMS), never by vehicle or litres: Matched / Litres differ (registration differences flagged), or
  *Missing in FMS/RPS* when that transaction is not in the exports;
- an order with no fill is *Order not filled* (not a gap);
- a pump fill for a subcontractor's vehicle with no order is *Missing in TMS*. Autoforce's own vehicles
  (subcontractor "AUTOFORCE") use orders only now and then, so their orders do not make the vehicle tracked;
- in the fuel split a pump transaction linked to a subcontractor's order is **Subcontractors**, whatever account it was
  pumped on.
Weekly exports can be imported in any order: per transaction and per order the latest export wins, an open order never
undoes a stored fill, and a fill row without its order keeps the order details already stored.

**Checks: fills that cannot be right as recorded** (`src/lib/compare/checks.ts`), whatever the comparison says:

| Check | When |
|---|---|
| TMS: stations minutes apart | the TMS has the vehicle filling at different places closer together than *Different places within* (Settings → Comparison, default 60 min; 0 = off) |
| Pump: depots minutes apart | the same on the FMS / RPS records |
| TMS: same fill twice | same vehicle, station and litres twice within that time, and the pump does not have both |
| TMS: odometer went down | a fill's odometer is lower than the vehicle's previous fill |

Different places = stations / depots whose sites do not overlap (FMS "Middelburg Truckstop" and RPS "Middelburg" are one
place); a blank station is unknown, never different. TMS fills without a time (office capture) and subcontractor order
rows (their station is the one ordered for) are not used for the time checks. Each check lists what the other side has
for the vehicle within 6 hours and which TMS fills have no pump record, e.g. DFW514NC on 1 Nov: 4 TMS fills at 3 stations
in 4 minutes, one pump fill (444 L, Markman Ranger Road 06:35), so 3 TMS fills (637 L) have no pump record.
The **vehicle timeline** (click a registration) shows a vehicle's TMS and pump records side by side, day by day, with
its checks marked.

**Step 2: FMS/RPS ↔ invoices** uses the validation engine below (groups per supplier × site × account × day × price
against confirmed invoice lines); each pump transaction carries its group's result into Step 1's lines.

Views: overview (key figures, gaps per day, checks, the two step tables, fuel split, day by day, by TMS station, by
depot), checks, every line with filters (gaps by default), invoice groups, vehicles, vehicle timeline. Self-checks: every
record in the period is in exactly one line, totals tie, and the result is the same whatever order the rows arrive in
(tests/compare.test.ts, including a golden run on the sample TMS export over the whole of November).
tests/independent.test.ts re-checks the November sample without the matcher: every line's result re-derived from its
own records, every total recomputed from the files, a search for any missed match (1 to 1 and 2–3 part splits), and
the AFB order numbers printed on FMS records against the TMS order links.

**Reports** (menu → Reports, `/api/reports/<kind>?from=&to=`, permission *reports.export*; `src/lib/server/reports/compareExcel.ts`).
Every report opens with the period, who generated it and the self-check result; a line that pairs a record inside the
period with one outside it says so in *Outside period*.

| Report | Sheets |
|---|---|
| Full comparison (also *Export Excel* on the comparison) | all of the sheets below, plus Day by day, All lines, Vehicles, TMS stations, FMS-RPS depots |
| Gaps and checks | Gaps, Checks, Invoice gaps, Exceptions (errors and warnings) |
| Invoice reconciliation | By site (dispensed / invoiced / differences per site and account), Invoices (one row each, with result), Invoice groups, Exceptions |
| Fuel split | Summary per category, Fuel split by site, Transactions (every pump transaction with its category and why) |
| Subcontractor fuel | per subcontractor: fills, litres, amount; every fill; orders by subcontractor; order lines |
| Vehicles | per vehicle; every line sorted by vehicle; checks |

Each also has a *Data* sheet: source coverage, record counts, the settings used and the self-checks.

## The invoice step (how pump transactions are checked against invoices)
1. Transactions are dated by the export profile's timestamp (RPS: *Dispensed At*), mapped depot → site and fleet
   group → billing account, and grouped per supplier × site × account × day × price.
2. Each confirmed invoice line is matched to its group. Expected amount = round(Σ litres × price, invoice decimals).
3. Status per group: MATCHED, QTY/PRICE/AMOUNT_VARIANCE, UNINVOICED, NO_TRANSACTIONS. Suggestions (date-field,
   subset-sum, misbilled account) never change figures.
4. Integrity assertions: every transaction and invoice line is accounted for exactly once and totals tie to detail.
   Every run is repeated with the inputs in reverse order and must give the identical result; if a self-check
   fails the comparison says so in red and its figures must not be relied on.
5. Fuel split (card on the comparison, sheet in the export): every pump transaction is placed by an explicit
   category rule. Anything no rule matches is shown as *Uncategorised* (never a default): add a rule.

Supplier re-issues (same invoice number, different contents) are held as version conflicts: none is used
until a reviewer marks which version replaces the others.

### Independent AI cross-check (v2)
A background worker sends every stored invoice's PDF page(s) to the AI, which reads it **without seeing what the
text parser read**. Number, date, reference, customer, supplier VAT number, grand total and every line field are
compared. Rule: *the AI can add doubt, never remove it*: it never changes a figure.
- AGREED: a text-read invoice that passes every check is auto-confirmed (only now; never before the AI agrees).
- DISAGREED: the invoice stays pending with the differing fields side by side; confirming needs a note. An invoice
  the system had already confirmed is re-opened.
- FAILED (3 attempts): held for a person; a system-confirmed invoice is re-opened.
Settings → AI: switch, and an optional separate cross-check model (a different model makes shared misreads less likely).
