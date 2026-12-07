# JBM Fuel Validator

Compares fuel records in three steps and reports where they match and where there are gaps:
**TMS** (the fleet's own fill records) → **FMS / RPS** pump transactions → **supplier invoices** (PDF).
The comparison is the home page; it changes no data. Also: import history, invoice review, validation
batches with approval, a fuel split (Quads / Subcontractors / Combined / Own fleet) and Excel export.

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

## End-to-end smoke test
Runs the real sample files through the running app over HTTP, against a throwaway `fuel_validator_e2e` database
(the script refuses any other database):
```
DATABASE_URL=<…/fuel_validator_e2e…> BASE_URL=http://127.0.0.1:3092 npx tsx scripts/e2e-smoke.ts
```

## End-to-end test of the comparison (v3)
`powershell -ExecutionPolicy Bypass -File scriptsRun-E2E-Compare.ps1` wipes and rebuilds the throwaway
`fuel_validator_e2e` database (same server and role as .env), builds this working copy into
`%TEMP%v-e2e-compareapp` (never the repo's .next, which production serves), starts it on 127.0.0.1:3092 and
runs `scripts/e2e-compare.ts`: TMS + all FMS/RPS exports + invoices uploaded over HTTP, the November comparison
checked against the hand-verified figures through the pages and the Excel export, a corrected TMS export replacing
and then restoring fills, a tolerance change, permissions and the audit trail.

## Browser smoke test
Drives Chrome through sign-in, uploads, invoice review, a batch run and export (`scripts/ui-smoke.mjs`; needs the
sample data and a throwaway `*_ui_e2e` database; see the header of the script).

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
| Matched, date differs | litres within the tolerance, dates up to N days apart (default 1: office capture is often date-only or late) |
| Matched, split fill | one fill = 2..3 records on the other side, totals within the tolerance |
| Litres differ *(gap)* | same vehicle, same day, litres further apart than the tolerance |
| In TMS, not in FMS/RPS *(gap)* | TMS fill at a station that is an FMS/RPS site, no pump record |
| In FMS/RPS, not in TMS *(gap)* | pump record for a vehicle the TMS tracks, no TMS fill |
| In TMS, other station | station that no site lists (e.g. Izusa Depo): no pump record expected |
| Vehicle not in TMS | pump record for a vehicle that never appears in the TMS (equipment, bowsers, subcontractors) |

The TMS station is not used to match (drivers sometimes pick the wrong one); a matched line whose station is not the
pump's site is flagged. Which TMS station is which site: Reference data → Sites → *TMS station names*. Tolerance,
days apart and split size: Settings → Comparison.

**Step 2: FMS/RPS ↔ invoices** uses the validation engine below (groups per supplier × site × account × day × price
against confirmed invoice lines); each pump transaction carries its group's result into Step 1's lines.

Views: overview (flow, tiles per result, day by day, by TMS station, by depot), every line with filters (gaps by
default), invoice groups, by vehicle. **Export Excel** gives the same as sheets (Summary, Day by day, Gaps, All lines,
Invoice groups, Vehicles, TMS stations, FMS-RPS depots). Self-checks: every record in the period is in exactly one
line, totals tie, and the result is the same whatever order the rows arrive in (tests/compare.test.ts, including a
golden run on the sample TMS export over the whole of November).

## How validation works (summary)
1. Transactions are dated by the export profile's timestamp (RPS: *Dispensed At*), mapped depot → site and fleet
   group → billing account, and grouped per supplier × site × account × day × price.
2. Each confirmed invoice line is matched to its group. Expected amount = round(Σ litres × price, invoice decimals).
3. Status per group: MATCHED, QTY/PRICE/AMOUNT_VARIANCE, UNINVOICED, NO_TRANSACTIONS. Suggestions (date-field,
   subset-sum, misbilled account) never change figures.
4. Integrity assertions: every transaction and invoice line is accounted for exactly once and totals tie to detail.
   Every run is repeated with the inputs in reverse order and must give the identical result; the saved batch is
   read back and compared field by field. A failing batch cannot be approved.
5. Fuel split: every transaction must be placed by an explicit category rule. Anything no rule matches is
   *Uncategorised*, which cannot be accepted with a note: add a rule and re-run.
6. At approval the batch is recalculated from the current data; if anything changed since the run (invoice
   confirmed/re-opened/replaced, new transactions, edited rules or settings) approval is refused until it is
   re-run. Invoices still pending review in the period also block approval.
7. Every non-match and every error exception needs a resolution note; another user approves (configurable);
   approved batches are locked; re-runs create a new version. Exports are built from the stored batch.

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
Person-confirmed invoices the AI did not agree with appear as a warning in every batch that uses them.
Settings → AI: switch, and an optional separate cross-check model (a different model makes shared misreads less likely).

### AI set-up suggestions (v2)
When the system meets something it has not been set up for, a user with *reference.manage* can ask the AI to draft
the set-up. The AI only drafts; the system tests the draft by re-running the real import, matching and categorising
code with the change in place, and a person applies it (menu: **AI suggestions**). Nothing changes until then.

| Stuck item | Where to ask | The draft must... |
|---|---|---|
| Vehicle no category rule covers | Reference data → Fuel split | place those transactions, change no other transaction's category |
| Unmapped depot | Reference data → Depot mappings | map every transaction of that depot, change no mapped or excluded row (never proposes *exclude*) |
| Unrecognised invoice | Invoice page | make it match supplier / site / account, change how no other invoice matches (never creates accounts) |
| Unreadable PDF page (new layout) | Invoices → unread pages | read the page, add up, agree with an independent AI read of the PDF, leave pages the existing layouts read unchanged |
| Unknown CSV export | Upload result | be recognised uniquely and read every sample row (only the header and first 40 lines are sent) |

A draft that fails a check cannot be applied. Apply re-runs the checks against the data at that moment.
Applying a layout re-reads the PDF's unread pages; the new invoices still go through the cross-check and review.
Applying a rule or mapping does not change approved batches: re-run open batches to use it.
Settings → AI: switch for the suggestions.

### Reports (v2)
Menu **Reports** (permission *reports.view*; Excel export needs *reports.export*). Built only from saved batch
results: approved batches, plus batches still in review when "Include batches still in review" is ticked (shown
as provisional, marked *). Fuel that no batch has checked is never in the figures; the coverage tiles show how much
of the period's fuel is in approved batches, in batches in review, or not in any batch yet.
- Fuel split by month (chart + table): litres and contract-price amounts per fuel category, as split in each batch.
- Spend by supplier and site: litres dispensed, amount at contract price, invoices, invoiced excl./incl. VAT.
- Variances by month and the largest variances, with links to the batch. Net figures use the same definitions as
  a batch's totals (everything invoiced minus everything dispensed), so a single batch's report ties to the batch.
- Fuel per vehicle: fills, litres, average fill, amount charged, first and last date.

Each day/site/account group and each transaction is counted once. Approval refuses a batch that overlaps an
already-approved batch; to correct an approved period, re-run that batch: the new version is reviewed and, once
approved, replaces the old one (marked superseded).
