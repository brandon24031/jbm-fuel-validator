"use client";
import { useActionState, useState } from "react";
import { createManualInvoiceAction } from "@/app/actions/invoices";

type Line = { description: string; quantity: string; unitPrice: string; discountPercent: string; vatPercent: string; exclTotal: string; inclTotal: string };
export type ManualInitial = {
  number: string; date: string; reference: string; supplierName: string; supplierVatNumber: string; customerName: string; amountDecimals: number;
  lines: Line[]; importFileId?: string; pageFailureId?: string; sourcePages: number[];
};

const emptyLine: Line = { description: "", quantity: "", unitPrice: "", discountPercent: "0", vatPercent: "0", exclTotal: "", inclTotal: "" };

export function ManualInvoiceForm({ initial, suppliers, customers }: { initial: ManualInitial; suppliers: { name: string; vat: string; decimals: number | null }[]; customers: string[] }) {
  const [state, action, pending] = useActionState(createManualInvoiceAction, undefined);
  const [v, setV] = useState(initial);
  const set = (k: keyof ManualInitial, val: unknown) => setV((o) => ({ ...o, [k]: val }));
  const setLine = (i: number, k: keyof Line, val: string) => setV((o) => ({ ...o, lines: o.lines.map((l, j) => (j === i ? { ...l, [k]: val } : l)) }));

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="payload" value={JSON.stringify({ ...v, method: "MANUAL" })} />
      <div className="grid gap-3 md:grid-cols-3">
        <div><label className="label">Invoice number</label><input className="input w-full" value={v.number} onChange={(e) => set("number", e.target.value)} required /></div>
        <div><label className="label">Invoice date</label><input className="input w-full" type="date" value={v.date} onChange={(e) => set("date", e.target.value)} required /></div>
        <div><label className="label">Reference (as printed, e.g. MARKMAN RR - 23/11/2026)</label><input className="input w-full" value={v.reference} onChange={(e) => set("reference", e.target.value)} /></div>
        <div>
          <label className="label">Supplier</label>
          <input className="input w-full" list="suppliers" value={v.supplierName} onChange={(e) => {
            const s = suppliers.find((x) => x.name === e.target.value);
            setV((o) => ({ ...o, supplierName: e.target.value, ...(s ? { supplierVatNumber: s.vat, amountDecimals: s.decimals ?? o.amountDecimals } : {}) }));
          }} required />
          <datalist id="suppliers">{suppliers.map((s) => <option key={s.name} value={s.name} />)}</datalist>
        </div>
        <div><label className="label">Supplier VAT number</label><input className="input w-full" value={v.supplierVatNumber} onChange={(e) => set("supplierVatNumber", e.target.value)} /></div>
        <div>
          <label className="label">Customer (as printed)</label>
          <input className="input w-full" list="customers" value={v.customerName} onChange={(e) => set("customerName", e.target.value)} required />
          <datalist id="customers">{customers.map((c) => <option key={c} value={c} />)}</datalist>
        </div>
        <div>
          <label className="label">Decimals printed on amounts</label>
          <select className="input" value={v.amountDecimals} onChange={(e) => set("amountDecimals", Number(e.target.value))}>
            {[2, 3, 4].map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
      </div>
      <div className="overflow-auto">
        <table className="data">
          <thead><tr><th>Description</th><th>Quantity (L)</th><th>Excl. price</th><th>Disc %</th><th>VAT %</th><th>Excl. total</th><th>Incl. total</th><th></th></tr></thead>
          <tbody>
            {v.lines.map((l, i) => (
              <tr key={i}>
                {(["description", "quantity", "unitPrice", "discountPercent", "vatPercent", "exclTotal", "inclTotal"] as const).map((k) => (
                  <td key={k}><input className={`input ${k === "description" ? "w-56" : "w-28 text-right"}`} value={l[k]} inputMode={k === "description" ? "text" : "decimal"} onChange={(e) => setLine(i, k, e.target.value)} required={k !== "discountPercent" && k !== "vatPercent"} /></td>
                ))}
                <td>{v.lines.length > 1 && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setV((o) => ({ ...o, lines: o.lines.filter((_, j) => j !== i) }))}>Remove</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setV((o) => ({ ...o, lines: [...o.lines, { ...emptyLine }] }))}>Add line</button>
      <p className="text-xs text-slate-500">Type the figures exactly as printed. Totals are not calculated for you: the server checks them against quantity × price and flags any difference.</p>
      {state?.error && <p className="text-sm text-red-700" role="alert">{state.error}</p>}
      <button className="btn" disabled={pending}>{pending ? "Saving…" : "Save for review"}</button>
    </form>
  );
}

export { emptyLine };
