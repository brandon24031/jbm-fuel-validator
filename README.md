# JBM Fuel Validator

Validates supplier fuel invoices (PDF) against the fuel transaction exports (FMS / RPS CSV), with
import history, review queues, versioned validation batches, approval, a fuel split
(Quads / Subcontractors / Combined / Own fleet) and Excel/CSV export.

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

## Browser smoke test
Drives Chrome through sign-in, uploads, invoice review, a batch run and export (`scripts/ui-smoke.mjs`; needs the
sample data and a throwaway `*_ui_e2e` database; see the header of the script).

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
