"use client";
import { useState } from "react";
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
      <p className="mt-2 text-xs text-slate-500">
        Invoices whose text reads cleanly and passes every arithmetic check are confirmed automatically, if that setting is on. Everything else waits for review. Pages that cannot be read (scans) are listed for AI OCR or manual entry.
      </p>
      {results.map((r, i) => (
        <div key={i} className={`mt-3 rounded-md border p-3 text-sm ${r.ok && !r.failedPages.length ? "border-green-300 bg-green-50" : r.ok ? "border-amber-300 bg-amber-50" : "border-red-300 bg-red-50"}`}>
          <div className="font-semibold">{r.fileName}</div>
          {(r.error || r.message) && <div>{r.error ?? r.message}</div>}
          {r.ok && (
            <div className="mt-1 text-slate-700">
              {r.pages} page(s) · {r.created.length} invoice(s) added · {r.identicalAlreadyStored.length} identical to invoices already stored{r.identicalAlreadyStored.length ? ` (${r.identicalAlreadyStored.join(", ")})` : ""} · {r.failedPages.length} unreadable page(s)
            </div>
          )}
          {r.created.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-xs">
              {r.created.map((c) => (
                <li key={c.id}>
                  <a className="underline" href={`/invoices/${c.id}`}>{c.number}</a>: {c.status}
                  {c.issues.map((x, k) => <div key={k} className="text-red-800">[{x.code}] {x.message}</div>)}
                </li>
              ))}
            </ul>
          )}
          {r.failedPages.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-xs text-red-800">
              {r.failedPages.map((p) => <li key={p.pageNumber}>Page {p.pageNumber}: {p.status === "NO_TEXT" ? "no text layer (scan)" : (p.errors ?? []).join("; ")}</li>)}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
