"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { suggestExportProfileAction } from "@/app/actions/assist";

type Issue = { row: number; severity: string; code: string; message: string };
type Outcome = {
  ok: boolean; fileName: string; profileCode: string | null; fleetGroup: string | null; rows: number; inserted: number;
  alreadyImported: number; skipped: number; issues: Issue[]; importFileId?: string; error?: string;
  replaced?: number; from?: string | null; to?: string | null;
};

export function TransactionUpload({ fleetGroups, canSuggest }: { fleetGroups: string[]; canSuggest: boolean }) {
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [override, setOverride] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Outcome[]>([]);
  const [sources, setSources] = useState<Record<string, File>>({});
  const [drafting, setDrafting] = useState("");

  async function draftFormat(fileName: string) {
    const f = sources[fileName];
    if (!f) return;
    setDrafting(fileName);
    // Only the header and the first lines are sent to the AI.
    const sample = (await f.text()).split(/\r?\n/).slice(0, 40).join("\n");
    await suggestExportProfileAction(fileName, sample);
  }

  async function upload() {
    setBusy(true);
    const out: Outcome[] = [];
    for (const f of files) {
      const fd = new FormData();
      fd.set("file", f);
      if (override) fd.set("fleetGroup", override);
      try {
        const res = await fetch("/api/imports/transactions", { method: "POST", body: fd });
        const j = await res.json();
        out.push(j.error ? { ok: false, fileName: f.name, profileCode: null, fleetGroup: null, rows: 0, inserted: 0, alreadyImported: 0, skipped: 0, issues: [], error: j.error } : j);
      } catch (e) {
        out.push({ ok: false, fileName: f.name, profileCode: null, fleetGroup: null, rows: 0, inserted: 0, alreadyImported: 0, skipped: 0, issues: [], error: String(e) });
      }
      setResults([...out]);
    }
    setBusy(false);
    setSources(Object.fromEntries(files.map((f) => [f.name, f])));
    setFiles([]);
    router.refresh();
  }

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label">Export files (.csv: TMS, FMS or RPS)</label>
          <input type="file" accept=".csv" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} className="text-sm" />
        </div>
        <div>
          <label className="label">Fleet group</label>
          <select className="input" value={override} onChange={(e) => setOverride(e.target.value)}>
            <option value="">Detect from file</option>
            {fleetGroups.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        </div>
        <button className="btn" disabled={busy || files.length === 0} onClick={upload}>{busy ? "Importing…" : `Import ${files.length || ""} file${files.length === 1 ? "" : "s"}`}</button>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        The type of export is recognised from its columns. Each file is checked completely before anything is saved; a file with any error is rejected as a whole. FMS/RPS transactions already imported (same export and transaction number) are skipped. A TMS export replaces the TMS fills already stored for the dates it covers, so a corrected TMS export can simply be imported again. The fleet group choice applies to FMS/RPS only.
      </p>
      {results.map((r, i) => (
        <div key={i} className={`mt-3 rounded-md border p-3 text-sm ${r.ok ? "border-green-300 bg-green-50" : "border-red-300 bg-red-50"}`}>
          <div className="font-semibold">{r.fileName}: {r.ok ? "imported" : "rejected, nothing saved"}</div>
          {r.error && <div>{r.error}</div>}
          {!r.error && r.profileCode === "TMS" && (
            <div className="mt-1 text-slate-700">
              TMS export · {r.from ?? "?"} → {r.to ?? "?"} · {r.rows} fills{r.ok ? ` · ${r.inserted} saved · ${r.replaced ?? 0} earlier fills replaced` : ""}
            </div>
          )}
          {!r.error && r.profileCode !== "TMS" && (
            <div className="mt-1 text-slate-700">
              Export {r.profileCode ?? "unknown"} · fleet group {r.fleetGroup ?? "per row"} · {r.rows} rows · {r.inserted} new · {r.alreadyImported} already imported · {r.skipped} skipped
            </div>
          )}
          {canSuggest && r.issues.some((x) => x.code === "PROFILE_UNKNOWN") && sources[r.fileName] && (
            <div className="mt-2">
              <button className="btn btn-secondary btn-sm" disabled={!!drafting} onClick={() => draftFormat(r.fileName)}>
                {drafting === r.fileName ? "The AI is drafting…" : "Draft this export format with AI"}
              </button>
              <span className="ml-2 text-xs text-slate-600">Sends the header and first lines to the AI; the draft is tested on them and needs your approval.</span>
            </div>
          )}
          {r.issues.length > 0 && (
            <ul className="mt-2 max-h-56 list-disc overflow-auto pl-5 text-xs">
              {r.issues.map((x, k) => (
                <li key={k} className={x.severity === "ERROR" ? "text-red-800" : x.severity === "WARNING" ? "text-amber-800" : "text-slate-600"}>
                  {x.row ? `Row ${x.row}: ` : ""}[{x.code}] {x.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
