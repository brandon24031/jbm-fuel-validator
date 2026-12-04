# JBM Fuel Validator

Validates supplier fuel invoices (PDF) against the fuel transaction exports (FMS / RPS CSV), with
import history, review queues, versioned validation batches, approval, a fuel split
(Quads / Subcontractors / Combined / Own fleet) and Excel/CSV export.

## Stack
Next.js 16 (App Router) · Prisma 7 on PostgreSQL 18 (local service `postgresql-x64-18`) · decimal.js for all
money and litres (no floating point) · pdf.js text extraction · optional OpenRouter AI OCR · exceljs.

## Configuration (`.env`, not committed)
| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection for the `fuel_validator` database |
| `FILE_STORAGE_PATH` | Default folder for uploaded originals (also editable in Settings) |
| `APP_SECRET` | 32-byte base64 key used to encrypt the OpenRouter API key at rest |
| `COOKIE_SECURE` | `true` when served over HTTPS |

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
   A failing batch cannot be approved.
5. Every non-match and every error exception needs a resolution note; another user approves (configurable);
   approved batches are locked; re-runs create a new version. Exports are built from the stored batch.

Supplier re-issues (same invoice number, different contents) are held as version conflicts: none is used
until a reviewer marks which version replaces the others.
