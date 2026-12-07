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
      <PageHeader title="Settings" />
      <Card title="Comparison: TMS against FMS / RPS" className="scroll-mt-4">
        <form id="comparison" action={saveSettingsAction} className="grid max-w-4xl gap-4 md:grid-cols-3">
          <input type="hidden" name="_key" value="comparison" />
          <Field label="Litre tolerance (L)" help="TMS often rounds (400 vs 400.27)."><input name="litreTolerance" className="input w-full" defaultValue={cmp.litreTolerance} /></Field>
          <Field label="Days apart" help="TMS date against pump date, 0 to 3."><input name="dateWindowDays" type="number" min={0} max={3} className="input w-full" defaultValue={cmp.dateWindowDays} /></Field>
          <Field label="Split fills: max records" help="1 = off."><input name="maxSplitParts" type="number" min={1} max={4} className="input w-full" defaultValue={cmp.maxSplitParts} /></Field>
          <Field label="Checks: different places within (min)" help="Fills of one vehicle at different stations closer together than this are a check. 0 = off."><input name="placesApartMinutes" type="number" min={0} max={720} className="input w-full" defaultValue={cmp.placesApartMinutes} /></Field>
          <div className="md:col-span-3"><button className="btn">Save comparison settings</button></div>
        </form>
      </Card>
      <Card title="Validation (FMS / RPS against invoices)" className="scroll-mt-4">
        <form id="validation" action={saveSettingsAction} className="grid max-w-4xl gap-4 md:grid-cols-3">
          <input type="hidden" name="_key" value="validation" />
          <Field label="Litre tolerance (L)" help="0 = exact."><input name="litreTolerance" className="input w-full" defaultValue={v.litreTolerance} /></Field>
          <Field label="Amount tolerance (R)" help="0 = exact."><input name="amountTolerance" className="input w-full" defaultValue={v.amountTolerance} /></Field>
          <Field label="Rounding">
            <select name="roundingMode" className="input w-full" defaultValue={v.roundingMode}><option value="HALF_UP">Half up</option><option value="HALF_EVEN">Half even (banker's)</option><option value="DOWN">Down (truncate)</option></select>
          </Field>
          <Field label="Row amount tolerance (R)" help="Flags rows where litres × price ≠ amount."><input name="rowAmountTolerance" className="input w-full" defaultValue={v.rowAmountTolerance} /></Field>
          <Field label="Price differs from contract price">
            <select name="contractPriceMismatch" className="input w-full" defaultValue={v.contractPriceMismatch}><option value="WARNING">Warning</option><option value="ERROR">Error</option></select>
          </Field>
          <Field label="Diagnostic: days either side" help="0–7."><input name="diagnosticDays" type="number" min={0} max={7} className="input w-full" defaultValue={v.diagnosticDays} /></Field>
          <Field label="Diagnostic: max transactions combined" help="1 to 3."><input name="diagnosticMaxCombination" type="number" min={1} max={3} className="input w-full" defaultValue={v.diagnosticMaxCombination} /></Field>
          <Field label="Invoices"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="autoConfirmTextInvoices" defaultChecked={v.autoConfirmTextInvoices} /> Auto-confirm invoices that pass every check</label></Field>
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
          <div className="md:col-span-2"><Field label="Folder for uploaded originals"><input name="filesPath" className="input w-full" defaultValue={st.filesPath} /></Field></div>
          <Field label="Max upload size (MB)"><input name="maxUploadMb" type="number" className="input w-full" defaultValue={st.maxUploadMb} /></Field>
          <div className="md:col-span-3"><button className="btn">Save storage settings</button></div>
        </form>
      </Card>
      <Card title="AI (OpenRouter)">
        <form id="ocr" action={saveSettingsAction} className="grid max-w-4xl gap-4 md:grid-cols-3">
          <input type="hidden" name="_key" value="ocr" />
          <div className="md:col-span-3"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={ocr.enabled} /> AI extraction for unreadable invoice pages</label></div>
          <Field label="Model id" help="OpenRouter, must accept PDF."><input name="model" className="input w-full" defaultValue={ocr.model} /></Field>
          <Field label="PDF handling">
            <select name="pdfEngine" className="input w-full" defaultValue={ocr.pdfEngine}><option value="native">Model reads the PDF (native)</option><option value="mistral-ocr">OCR engine (mistral-ocr)</option><option value="pdf-text">Text layer only</option></select>
          </Field>
          <Field label="API key" help={ocr.apiKeyEncrypted ? "A key is stored (encrypted). Leave blank to keep it." : "No key stored."}><input name="apiKey" type="password" autoComplete="off" className="input w-full" /></Field>
          <Field label="Timeout (seconds)"><input name="timeoutSeconds" type="number" className="input w-full" defaultValue={ocr.timeoutSeconds} /></Field>
          <div className="md:col-span-3"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="crossCheckEnabled" defaultChecked={ocr.crossCheckEnabled} /> AI cross-check of every invoice (never changes figures)</label></div>
          <Field label="Cross-check model" help="Blank = same as above."><input name="crossCheckModel" className="input w-full" defaultValue={ocr.crossCheckModel} /></Field>
          {ocr.apiKeyEncrypted && <Field label="Remove key"><label className="flex items-center gap-2 text-sm"><input type="checkbox" name="_clearKey" /> Delete the stored key</label></Field>}
          <div className="md:col-span-3"><button className="btn">Save AI settings</button></div>
        </form>
      </Card>
    </>
  );
}
