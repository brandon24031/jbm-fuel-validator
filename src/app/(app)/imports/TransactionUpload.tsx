"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

type Issue = { row: number; severity: string; code: string; message: string };
type Outcome = {
  ok: boolean; fileName: string; profileCode: string | null; fleetGroup: string | null; rows: number; inserted: number;
  alreadyImported: number; skipped: number; issues: Issue[]; importFileId?: string; error?: string;
  replaced?: number; from?: string | null; to?: string | null; newSites?: number;
};

const failed = (fileName: string, error: string): Outcome => ({ ok: false, fileName, profileCode: null, fleetGroup: null, rows: 0, inserted: 0, alreadyImported: 0, skipped: 0, issues: [], error });
const n = (x: number) => x.toLocaleString("en-ZA");

function detail(r: Outcome): string {
  if (r.profileCode === "TMS") return `TMS · ${r.from ?? "?"} → ${r.to ?? "?"} · ${n(r.inserted || r.rows)} fills${r.replaced ? ` · ${n(r.replaced)} replaced` : ""}`;
  if (r.profileCode === "TMS_ORDERS") return `TMS orders · ${r.from ?? "?"} → ${r.to ?? "?"} · ${n(r.inserted || r.rows)} saved${r.replaced ? ` · ${n(r.replaced)} replaced` : ""}${r.skipped ? ` · ${n(r.skipped)} already filled` : ""}`;
  return `${r.profileCode ?? "Export"} ${r.fleetGroup ?? ""} · ${n(r.inserted)} new${r.alreadyImported ? ` · ${n(r.alreadyImported)} already imported` : ""}${r.skipped ? ` · ${n(r.skipped)} skipped` : ""}`;
}

export function TransactionUpload({ fleetGroups }: { fleetGroups: string[] }) {
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [override, setOverride] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Outcome[]>([]);
  const [inputKey, setInputKey] = useState(0);
  async function upload() {
    setBusy(true);
    const out: Outcome[] = [];
    setResults([]);
    for (const f of files) {
      const fd = new FormData();
      fd.set("file", f);
      if (override) fd.set("fleetGroup", override);
      try {
        const res = await fetch("/api/imports/transactions", { method: "POST", body: fd });
        const j = await res.json();
        out.push(j.error ? failed(f.name, j.error) : j);
      } catch (e) {
        out.push(failed(f.name, String(e)));
      }
      setResults([...out]);
    }
    setBusy(false);
    setFiles([]);
    setInputKey((k) => k + 1);
    router.refresh();
  }
  const imported = results.filter((r) => r.ok).length;
  const newSites = results.reduce((a, r) => a + (r.newSites ?? 0), 0);

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label">Export files (.csv: TMS, TMS orders, FMS or RPS)</label>
          <input key={inputKey} type="file" accept=".csv" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} className="text-sm" />
        </div>
        <div>
          <label className="label">Fleet group</label>
          <select className="input" value={override} onChange={(e) => setOverride(e.target.value)}>
            <option value="">Detect from file</option>
            {fleetGroups.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        </div>
        <button className="btn" disabled={busy || files.length === 0} onClick={upload}>{busy ? `Importing ${results.length + 1} of ${files.length}…` : `Import ${files.length || ""} file${files.length === 1 ? "" : "s"}`}</button>
      </div>
      <p className="mt-2 text-xs text-slate-500">A file with any error is not saved. Fleet group applies to FMS / RPS only.</p>
      {results.length > 0 && (
        <div className="mt-3 rounded-md border border-slate-200">
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm">
            <span>
              <b>{imported} of {results.length} imported</b>
              {results.length > imported && <span className="text-red-700"> · {results.length - imported} rejected</span>}
              {newSites > 0 && <> · <Link className="underline" href="/reference?tab=sites">{newSites} new site{newSites === 1 ? "" : "s"} to set up</Link></>}
            </span>
            {!busy && <button type="button" className="text-xs text-slate-500 hover:text-slate-900" onClick={() => setResults([])}>Clear</button>}
          </div>
          <table className="data">
            <tbody>
              {results.map((r, i) => {
                const errors = r.error ? [r.error] : r.issues.filter((x) => x.severity === "ERROR").map((x) => `${x.row ? `Row ${x.row}: ` : ""}${x.message}`);
                const warnings = r.issues.filter((x) => x.severity === "WARNING").length;
                return (
                  <tr key={i}>
                    <td className="w-6">{r.ok ? <span className="text-green-700">✓</span> : <span className="text-red-700">✕</span>}</td>
                    <td>{r.importFileId ? <Link className="underline" href={`/imports/${r.importFileId}`}>{r.fileName}</Link> : r.fileName}</td>
                    <td className="text-xs">
                      {r.ok ? detail(r) : <span className="text-red-800">{errors.slice(0, 3).join(" · ")}{errors.length > 3 ? ` · +${errors.length - 3} more` : ""}</span>}
                      {r.ok && warnings > 0 && <span className="text-amber-800"> · {warnings} warning{warnings === 1 ? "" : "s"}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
