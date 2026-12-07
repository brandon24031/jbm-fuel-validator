import { requirePagePermission } from "@/lib/server/auth";
import { getSetting } from "@/lib/server/settings";
import { Card, PageHeader } from "@/components/ui";
import { saveSettingsAction } from "@/app/actions/settings";
import type { ReactNode } from "react";

function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
      {help && <p className="mt-0.5 text-xs text-slate-500">{help}</p>}
    </div>
  );
}

export default async function SettingsPage() {
  await requirePagePermission("settings.manage");
  const [v, sec, st, ocr, cmp] = await Promise.all([getSetting("validation"), getSetting("security"), getSetting("storage"), getSetting("ocr"), getSetting("comparison")]);
  return (
    <>
      <PageHeader title="Settings" subtitle="Every change is recorded in the audit log. Batches keep a copy of the settings they ran with." />
      <Card title="Comparison: TMS against FMS / RPS" className="scroll-mt-4">
        <form id="comparison" action={saveSettingsAction} className="grid max-w-4xl gap-4 md:grid-cols-3">
          <input type="hidden" name="_key" value="comparison" />
          <Field label="Litre tolerance (L)" help="Largest difference between TMS litres and pump litres still counted as the same fill. The TMS often rounds (400 against 400.27 pumped)."><input name="litreTolerance" className="input w-full" defaultValue={cmp.litreTolerance} /></Field>
          <Field label="Days apart" help="How many days the TMS date may be from the pump date (office capture is often date-only or a day late). 0 to 3."><input name="dateWindowDays" type="number" min={0} max={3} className="input w-full" defaultValue={cmp.dateWindowDays} /></Field>
          <Field label="Split fills: max records" help="One TMS fill pumped as several transactions (or the other way round) is matched on the total, up to this many records. 1 = off."><input name="maxSplitParts" type="number" min={1} max={4} className="input w-full" defaultValue={cmp.maxSplitParts} /></Field>
          <div className="md:col-span-3"><button className="btn">Save comparison settings</button></div>
        </form>
      </Card>
      <Card title="Validation (FMS / RPS against invoices)" className="scroll-mt-4">
        <form id="validation" action={saveSettingsAction} className="grid max-w-4xl gap-4 md:grid-cols-3">
          <input type="hidden" name="_key" value="validation" />
          <Field label="Litre tolerance (L)" help="Largest litre difference still treated as a match. 0 = exact."><input name="litreTolerance" className="input w-full" defaultValue={v.litreTolerance} /></Field>
          <Field label="Amount tolerance (R)" help="Largest amount difference still treated as a match. 0 = exact to the invoice's decimals."><input name="amountTolerance" className="input w-full" defaultValue={v.amountTolerance} /></Field>
          <Field label="Rounding" help="How expected amounts are rounded to the invoice's decimals.">
            <select name="roundingMode" className="input w-full" defaultValue={v.roundingMode}><option value="HALF_UP">Half up</option><option value="HALF_EVEN">Half even (banker's)</option><option value="DOWN">Down (truncate)</option></select>
          </Field>
          <Field label="Row amount tolerance (R)" help="Export rows where litres × price differs from the row amount by more than this are flagged."><input name="rowAmountTolerance" className="input w-full" defaultValue={v.rowAmountTolerance} /></Field>
          <Field label="Price differs from contract price" help="Raise it as an error (blocks approval until resolved) or a warning.">
            <select name="contractPriceMismatch" className="input w-full" defaultValue={v.contractPriceMismatch}><option value="WARNING">Warning</option><option value="ERROR">Error</option></select>
          </Field>
          <Field label="Diagnostic search: days either side" help="How far suggestions search for transactions that might explain a variance."><input name="diagnosticDays" type="number" min={0} max={7} className="input w-full" defaultValue={v.diagnosticDays} /></Field>
          <Field label="Diagnostic search: max transactions combined" help="1 to 3."><input name="diagnosticMaxCombination" type="number" min={1} max={3} className="input w-full" defaultValue={v.diagnosticMaxCombination} /></Field>
          <Field label="Approval"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="allowSelfApproval" defaultChecked={v.allowSelfApproval} /> Allow a user to approve a batch they ran</label></Field>
          <Field label="Invoices"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="autoConfirmTextInvoices" defaultChecked={v.autoConfirmTextInvoices} /> Auto-confirm invoices read from PDF text that pass every check</label></Field>
          <div className="md:col-span-3"><button className="btn">Save validation settings</button></div>
        </form>
      </Card>
      <Card title="Security">
        <form id="security" action={saveSettingsAction} className="grid max-w-4xl gap-4 md:grid-cols-4">
          <input type="hidden" name="_key" value="security" />
          <Field label="Session length (hours)"><input name="sessionHours" type="number" className="input w-full" defaultValue={sec.sessionHours} /></Field>
          <Field label="Failed logins before lockout"><input name="maxFailedLogins" type="number" className="input w-full" defaultValue={sec.maxFailedLogins} /></Field>
          <Field label="Lockout (minutes)"><input name="lockoutMinutes" type="number" className="input w-full" defaultValue={sec.lockoutMinutes} /></Field>
          <Field label="Minimum password length"><input name="minPasswordLength" type="number" className="input w-full" defaultValue={sec.minPasswordLength} /></Field>
          <div className="md:col-span-4"><button className="btn">Save security settings</button></div>
        </form>
      </Card>
      <Card title="File storage">
        <form id="storage" action={saveSettingsAction} className="grid max-w-4xl gap-4 md:grid-cols-3">
          <input type="hidden" name="_key" value="storage" />
          <div className="md:col-span-2"><Field label="Folder for uploaded originals" help="Files already stored stay where they are."><input name="filesPath" className="input w-full" defaultValue={st.filesPath} /></Field></div>
          <Field label="Max upload size (MB)"><input name="maxUploadMb" type="number" className="input w-full" defaultValue={st.maxUploadMb} /></Field>
          <div className="md:col-span-3"><button className="btn">Save storage settings</button></div>
        </form>
      </Card>
      <Card title="AI (OpenRouter)">
        <form id="ocr" action={saveSettingsAction} className="grid max-w-4xl gap-4 md:grid-cols-3">
          <input type="hidden" name="_key" value="ocr" />
          <div className="md:col-span-3"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={ocr.enabled} /> Enable AI extraction for invoice pages the PDF text reader cannot read</label></div>
          <Field label="Model id" help="OpenRouter model that accepts PDF input, e.g. a vision-capable model."><input name="model" className="input w-full" defaultValue={ocr.model} /></Field>
          <Field label="PDF handling">
            <select name="pdfEngine" className="input w-full" defaultValue={ocr.pdfEngine}><option value="native">Model reads the PDF (native)</option><option value="mistral-ocr">OCR engine (mistral-ocr)</option><option value="pdf-text">Text layer only</option></select>
          </Field>
          <Field label="API key" help={ocr.apiKeyEncrypted ? "A key is stored (encrypted). Leave blank to keep it." : "No key stored."}><input name="apiKey" type="password" autoComplete="off" className="input w-full" /></Field>
          <Field label="Timeout (seconds)"><input name="timeoutSeconds" type="number" className="input w-full" defaultValue={ocr.timeoutSeconds} /></Field>
          <div className="md:col-span-3"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="crossCheckEnabled" defaultChecked={ocr.crossCheckEnabled} /> Independent AI cross-check of every invoice: the AI re-reads each PDF without seeing the stored figures; invoices are only auto-confirmed when every field agrees</label></div>
          <div className="md:col-span-3"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="assistEnabled" defaultChecked={ocr.assistEnabled} /> AI set-up suggestions: the AI drafts rules, mappings, supplier set-up, invoice layouts and export formats for things the system has not seen before; the system tests each draft and only a person can apply it</label></div>
          <Field label="Cross-check model" help="Leave blank to use the model above. A different model makes a shared misreading less likely."><input name="crossCheckModel" className="input w-full" defaultValue={ocr.crossCheckModel} /></Field>
          {ocr.apiKeyEncrypted && <Field label="Remove key"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="_clearKey" /> Delete the stored key</label></Field>}
          <p className="text-xs text-slate-500 md:col-span-3">AI results are never used directly: every AI-extracted invoice is held for a person to check against the PDF and confirm. The cross-check can only hold an invoice back or re-open it; it never changes a figure.</p>
          <div className="md:col-span-3"><button className="btn">Save AI settings</button></div>
        </form>
      </Card>
    </>
  );
}
