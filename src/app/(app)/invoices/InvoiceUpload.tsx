"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

type Outcome = {
  ok: boolean; fileName: string; pages: number; message?: string; error?: string;
  created: { id: string; number: string; status: string; issues: { code: string; message: string }[] }[];
  identicalAlreadyStored: string[];
  failedPages: { pageNumber: number; status: string; errors?: string[] }[];
};

export function InvoiceUpload() {
  const router = useRouter();
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Outcome[]>([]);

  async function upload() {
    setBusy(true);
    const out: Outcome[] = [];
    for (const f of files) {
      const fd = new FormData();
      fd.set("file", f);
      try {
        const res = await fetch("/api/imports/invoices", { method: "POST", body: fd });
        const j = await res.json();
        out.push(j.error ? { ok: false, fileName: f.name, pages: 0, created: [], identicalAlreadyStored: [], failedPages: [], error: j.error } : j);
      } catch (e) {
        out.push({ ok: false, fileName: f.name, pages: 0, created: [], identicalAlreadyStored: [], failedPages: [], error: String(e) });
      }
      setResults([...out]);
    }
    setBusy(false);
    setFiles([]);
    router.refresh();
  }

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label">Invoice PDFs (single or merged)</label>
          <input type="file" accept=".pdf,application/pdf" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} className="text-sm" />
        </div>
        <button className="btn" disabled={busy || files.length === 0} onClick={upload}>{busy ? "Reading…" : `Upload ${files.length || ""} file${files.length === 1 ? "" : "s"}`}</button>
      </div>
      <p className="mt-2 text-xs text-slate-500">Invoices that pass every check are confirmed automatically (Settings); others wait for review.</p>
      {results.length > 0 && (
        <div className="mt-3 rounded-md border border-slate-200">
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm">
            <span>
              <b>{results.reduce((a, r) => a + r.created.length, 0)} invoice(s) added</b> from {results.length} file(s)
              {results.some((r) => r.created.some((c) => c.status === "PENDING")) && <> · <Link className="underline" href="/invoices?status=PENDING">review pending</Link></>}
            </span>
            {!busy && <button type="button" className="text-xs text-slate-500 hover:text-slate-900" onClick={() => setResults([])}>Clear</button>}
          </div>
          <table className="data">
            <tbody>
              {results.map((r, i) => (
                <tr key={i}>
                  <td className="w-6">{r.ok && !r.failedPages.length ? <span className="text-green-700">✓</span> : r.ok ? <span className="text-amber-700">!</span> : <span className="text-red-700">✕</span>}</td>
                  <td>{r.fileName}</td>
                  <td className="text-xs">
                    {r.ok ? (
                      <>
                        {r.pages} page(s) · {r.created.length} added{r.identicalAlreadyStored.length ? ` · ${r.identicalAlreadyStored.length} already stored` : ""}
                        {r.created.filter((c) => c.status === "PENDING").length > 0 && <span className="text-amber-800"> · {r.created.filter((c) => c.status === "PENDING").length} pending review</span>}
                        {r.failedPages.length > 0 && <span className="text-red-800"> · unreadable page(s) {r.failedPages.map((p) => p.pageNumber).join(", ")}</span>}
                      </>
                    ) : <span className="text-red-800">{r.error ?? r.message}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
