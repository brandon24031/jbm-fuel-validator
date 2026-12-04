import { Fragment } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { approvalCheck } from "@/lib/server/services/batches";
import { Card, PageHeader, Stat, StatusBadge, Tabs, dt, fmtL, fmtR, fmtNum, Empty, Badge } from "@/components/ui";
import { ConfirmButton } from "@/components/ConfirmButton";
import { approveBatchAction, rerunBatchAction, resolveExceptionAction } from "@/app/actions/batches";
import { UNCATEGORISED, UNCATEGORISED_NAME } from "@/lib/reconcile/categorize";

type Split = { categoryId: string; transactionCount: number; litres: string; amount: string };
type Diag = { code: string; message: string };

export default async function BatchPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; status?: string; sev?: string }> }) {
  const user = await requirePagePermission("reports.view");
  const { id } = await params;
  const sp = await searchParams;
  const tab = sp.tab ?? "summary";
  const b = await prisma.validationBatch.findUnique({ where: { id } });
  if (!b) notFound();
  const totals = b.totals as Record<string, string | number> & { categorySplit: Split[] };
  const ref = b.referenceSnapshot as { categories: { id: string; name: string }[] };
  const catName = new Map([...ref.categories.map((c) => [c.id, c.name] as const), [UNCATEGORISED, UNCATEGORISED_NAME] as const]);
  const integrity = b.integrity as { ok: boolean; failures: string[] };
  const summary = b.inputSummary as { files: { id: string; originalName: string; kind: string; sha256: string }[]; transactionsLoaded: number; confirmedInvoices: number; pendingInvoicesInPeriod: number; transactionCoverage?: { profileCode: string; from: string; to: string }[] };
  const gaps = (summary.transactionCoverage ?? []).filter((c) => c.from > b.periodFrom || c.to < b.periodTo);
  const [openErrors, openWarnings, check, versions] = await Promise.all([
    prisma.batchException.count({ where: { batchId: id, severity: "ERROR", resolution: "OPEN" } }),
    prisma.batchException.count({ where: { batchId: id, severity: "WARNING", resolution: "OPEN" } }),
    approvalCheck(id, user),
    prisma.validationBatch.findMany({ where: { name: b.name, periodFrom: b.periodFrom, periodTo: b.periodTo }, orderBy: { version: "asc" }, select: { id: true, version: true, status: true } }),
  ]);
  const base = `/batches/${id}`;
  const variance = Number(totals.netAmountVariance) !== 0 || Number(totals.netLitreVariance) !== 0;

  return (
    <>
      <PageHeader
        title={`Batch #${b.number} v${b.version}: ${b.name}`}
        subtitle={<>{b.periodFrom} → {b.periodTo} · <StatusBadge status={b.status} /> · run by {b.runBy}, {dt(b.runAt)}{b.approvedBy && <> · approved by {b.approvedBy}, {dt(b.approvedAt)}</>}</>}
        actions={
          <>
            {user.permissions.has("reports.export") && (
              <>
                <a className="btn" href={`/api/batches/${id}/export?format=xlsx`}>Export Excel</a>
                <a className="btn btn-secondary" href={`/api/batches/${id}/export?format=csv`}>Export CSV</a>
              </>
            )}
            {user.permissions.has("batches.run") && b.status === "IN_REVIEW" && (
              <form action={rerunBatchAction}><input type="hidden" name="id" value={id} /><ConfirmButton className="btn btn-secondary" message="Re-run with the current transactions, invoices and settings? This creates a new version and supersedes this one.">Re-run</ConfirmButton></form>
            )}
            {user.permissions.has("batches.run") && b.status === "APPROVED" && (
              <form action={rerunBatchAction}><input type="hidden" name="id" value={id} /><ConfirmButton className="btn btn-secondary" message="Re-run this approved batch with the current data (for example after a corrected invoice)? This creates a new version for review. This approved version keeps counting in reports until the new version is approved, which then replaces it.">Re-run</ConfirmButton></form>
            )}
          </>
        }
      />
      {b.status === "SUPERSEDED" && (() => {
        const latest = versions.at(-1);
        return <div className="mb-4 rounded-md border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm">This version is superseded.{latest && latest.id !== id && <> See <Link className="underline" href={`/batches/${latest.id}`}>v{latest.version}</Link>.</>}</div>;
      })()}
      {!integrity.ok && (
        <div className="mb-4 rounded-md border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900">
          <b>Integrity check failed.</b> This batch cannot be approved. {integrity.failures.join(" ")}
        </div>
      )}
      {gaps.length > 0 && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          The imported transactions do not cover the whole period: {gaps.map((g) => `${g.profileCode} ${g.from} → ${g.to}`).join(", ")}. Invoices outside those dates will show as having no transactions. Import the missing exports, then re-run.
        </div>
      )}
      {summary.pendingInvoicesInPeriod > 0 && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          {summary.pendingInvoicesInPeriod} invoice(s) dated in this period were still waiting for review when the batch ran and are not included. <Link className="underline" href="/invoices?status=PENDING">Review them</Link>, then re-run.
        </div>
      )}
      <Tabs
        active={tab}
        tabs={[
          { key: "summary", label: "Summary & fuel split", href: base },
          { key: "matches", label: `Reconciliation (${totals.matched as number + (totals.variances as number) + (totals.uninvoiced as number) + (totals.noTransactions as number)})`, href: `${base}?tab=matches` },
          { key: "exceptions", label: `Exceptions${openErrors + openWarnings ? ` (${openErrors + openWarnings} open)` : ""}`, href: `${base}?tab=exceptions` },
          { key: "transactions", label: "Transactions", href: `${base}?tab=transactions` },
        ]}
      />

      {tab === "summary" && (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-6">
            <Stat label="Groups matched exactly" value={totals.matched} tone="green" />
            <Stat label="Groups with variances" value={totals.variances} tone={totals.variances ? "red" : undefined} />
            <Stat label="Fuel with no invoice" value={totals.uninvoiced} tone={totals.uninvoiced ? "amber" : undefined} />
            <Stat label="Invoices with no fuel" value={totals.noTransactions} tone={totals.noTransactions ? "amber" : undefined} />
            <Stat label="Open errors" value={openErrors} tone={openErrors ? "red" : "green"} />
            <Stat label="Integrity" value={integrity.ok ? "Passed" : "Failed"} tone={integrity.ok ? "green" : "red"} />
            <Stat label="Transaction litres" value={fmtL(totals.transactionLitres)} />
            <Stat label="Invoiced litres" value={fmtL(totals.invoicedQuantity)} />
            <Stat label="Net litre variance" value={fmtL(totals.netLitreVariance)} tone={Number(totals.netLitreVariance) ? "red" : "green"} />
            <Stat label="Expected amount" value={fmtR(totals.expectedAmount, 4)} />
            <Stat label="Invoiced (excl.)" value={fmtR(totals.invoicedExclTotal, 4)} />
            <Stat label="Net amount variance" value={fmtR(totals.netAmountVariance, 4)} tone={variance ? "red" : "green"} />
          </div>
          <Card title="Fuel split (all reconciled fuel)">
            <table className="data max-w-3xl">
              <thead><tr><th>Category</th><th className="num">Transactions</th><th className="num">Litres</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {totals.categorySplit.map((s) => (
                  <tr key={s.categoryId}><td>{catName.get(s.categoryId) ?? s.categoryId}</td><td className="num">{s.transactionCount}</td><td className="num">{fmtL(s.litres)}</td><td className="num">{fmtR(s.amount, 4)}</td></tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td>Total</td>
                  <td className="num">{totals.categorySplit.reduce((a, s) => a + s.transactionCount, 0)}</td>
                  <td className="num">{fmtL(totals.transactionLitres)}</td>
                  <td className="num">{fmtR(totals.expectedAmount, 4)}</td>
                </tr>
              </tfoot>
            </table>
            <p className="mt-2 text-xs text-slate-500">Each group's expected amount is split over categories in proportion to litres, with remainders allocated so every split adds up to the group amount exactly.</p>
          </Card>
          <Card title="Approval">
            {b.status === "APPROVED" ? (
              <p className="text-sm">Approved by {b.approvedBy}, {dt(b.approvedAt)}{b.approvalNote ? `: "${b.approvalNote}"` : ""}. This batch is locked.</p>
            ) : check.canApprove && user.permissions.has("batches.approve") ? (
              <form action={approveBatchAction} className="space-y-2">
                <input type="hidden" name="id" value={id} />
                <textarea name="note" className="input w-full max-w-xl" rows={2} placeholder="Approval note (optional)" />
                <div><ConfirmButton message="Approve and lock this batch?">Approve batch</ConfirmButton></div>
              </form>
            ) : (
              <ul className="list-disc pl-5 text-sm text-slate-700">
                {check.reasons.map((r) => <li key={r}>{r}</li>)}
                {!user.permissions.has("batches.approve") && <li>You do not have permission to approve batches.</li>}
              </ul>
            )}
          </Card>
          <Card title="Inputs">
            <p className="mb-2 text-sm">{summary.transactionsLoaded} transactions loaded (period plus diagnostic margin) · {summary.confirmedInvoices} confirmed invoices</p>
            <table className="data">
              <thead><tr><th>File</th><th>Type</th><th>SHA-256</th></tr></thead>
              <tbody>{summary.files.map((f) => <tr key={f.id}><td>{f.kind === "TRANSACTIONS" ? <Link className="underline" href={`/imports/${f.id}`}>{f.originalName}</Link> : <a className="underline" href={`/api/files/${f.id}`} target="_blank">{f.originalName}</a>}</td><td>{f.kind}</td><td className="font-mono text-xs">{f.sha256}</td></tr>)}</tbody>
            </table>
            <details className="mt-3 text-sm"><summary className="cursor-pointer">Settings used</summary><pre className="mt-2 overflow-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(b.settingsSnapshot, null, 2)}</pre></details>
            {versions.length > 1 && (
              <div className="mt-3 text-sm">Versions: {versions.map((v) => <Link key={v.id} className={`mr-3 underline ${v.id === id ? "font-semibold" : ""}`} href={`/batches/${v.id}`}>v{v.version} ({v.status.toLowerCase().replace("_", " ")})</Link>)}</div>
            )}
          </Card>
        </>
      )}

      {tab === "matches" && <MatchesTab id={id} status={sp.status} catName={catName} categories={ref.categories} />}
      {tab === "exceptions" && <ExceptionsTab id={id} sev={sp.sev} canResolve={user.permissions.has("exceptions.resolve") && b.status === "IN_REVIEW"} />}
      {tab === "transactions" && <TransactionsTab id={id} catName={catName} />}
    </>
  );
}

async function MatchesTab({ id, status, catName, categories }: { id: string; status?: string; catName: Map<string, string>; categories: { id: string; name: string }[] }) {
  const matches = await prisma.batchMatch.findMany({ where: { batchId: id, ...(status === "problems" ? { status: { not: "MATCHED" } } : status ? { status } : {}) }, orderBy: { sortOrder: "asc" } });
  const base = `/batches/${id}?tab=matches`;
  return (
    <Card>
      <div className="mb-3 flex gap-3 text-sm">
        {[["", "All"], ["problems", "Needs attention"], ["MATCHED", "Matched"], ["UNINVOICED", "No invoice"], ["NO_TRANSACTIONS", "No transactions"]].map(([k, l]) => (
          <Link key={k} href={k ? `${base}&status=${k}` : base} className={`underline ${(status ?? "") === k ? "font-semibold" : ""}`}>{l}</Link>
        ))}
      </div>
      {matches.length === 0 ? <Empty>Nothing to show.</Empty> : (
        <div className="max-h-[75vh] overflow-auto">
          <table className="data">
            <thead>
              <tr>
                <th>Date</th><th>Site</th><th>Account</th><th>Status</th><th>Invoice</th><th className="num">Invoiced L</th><th className="num">Txn L</th><th className="num">Δ L</th>
                <th className="num">Inv. price</th><th className="num">Pump price</th><th className="num">Contract</th><th className="num">Invoiced R</th><th className="num">Expected R</th><th className="num">Δ R</th><th className="num">Txns</th>
                {categories.map((c) => <th key={c.id} className="num">{c.name} L</th>)}
              </tr>
            </thead>
            <tbody>
              {matches.map((m) => {
                const split = new Map((m.categorySplit as Split[]).map((s) => [s.categoryId, s]));
                const diags = m.diagnostics as Diag[];
                return (
                  <Fragment key={m.id}>
                    <tr>
                      <td>{m.businessDate}</td><td>{m.siteName}</td><td>{m.accountName}</td>
                      <td><StatusBadge status={m.status} />{m.issues.length > 0 && <div className="text-[10px] text-slate-500">{m.issues.join(", ")}</div>}</td>
                      <td>{m.invoiceId ? <Link className="underline" href={`/invoices/${m.invoiceId}`}>{m.invoiceNumber}</Link> : "—"}</td>
                      <td className="num">{fmtL(m.invoiceQuantity)}</td>
                      <td className="num">{m.transactionCount ? fmtL(m.transactionLitres) : "—"}</td>
                      <td className={`num ${m.litreVariance && Number(m.litreVariance) !== 0 ? "font-semibold text-red-700" : ""}`}>{fmtL(m.litreVariance)}</td>
                      <td className="num">{fmtNum(m.invoiceUnitPrice, 2)}</td>
                      <td className="num">{fmtNum(m.transactionUnitPrice, 2)}</td>
                      <td className="num">{fmtNum(m.contractPrice, 2)}</td>
                      <td className="num">{fmtR(m.invoiceExclTotal, m.amountDecimals)}</td>
                      <td className="num">{fmtR(m.expectedAmount, m.amountDecimals)}</td>
                      <td className={`num ${m.amountVariance && Number(m.amountVariance) !== 0 ? "font-semibold text-red-700" : ""}`}>{fmtR(m.amountVariance, m.amountDecimals)}</td>
                      <td className="num">{m.transactionCount}</td>
                      {categories.map((c) => <td key={c.id} className="num">{split.get(c.id) ? fmtL(split.get(c.id)!.litres) : ""}</td>)}
                    </tr>
                    {diags.length > 0 && (
                      <tr>
                        <td colSpan={15 + categories.length} className="bg-amber-50/50 text-xs">
                          {diags.map((d, i) => <div key={i}><Badge tone="blue">Suggestion</Badge> {d.message}</div>)}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500">Suggestions are possible explanations found by searching nearby days and other groups. They never change any figure. {catName.size} fuel categories configured.</p>
    </Card>
  );
}

async function ExceptionsTab({ id, sev, canResolve }: { id: string; sev?: string; canResolve: boolean }) {
  const ex = await prisma.batchException.findMany({ where: { batchId: id, ...(sev ? { severity: sev } : {}) }, orderBy: [{ resolution: "desc" }, { severity: "asc" }, { code: "asc" }] });
  const base = `/batches/${id}?tab=exceptions`;
  return (
    <Card>
      <div className="mb-3 flex gap-3 text-sm">
        {[["", "All"], ["ERROR", "Errors"], ["WARNING", "Warnings"], ["INFO", "Info"]].map(([k, l]) => <Link key={k} href={k ? `${base}&sev=${k}` : base} className={`underline ${(sev ?? "") === k ? "font-semibold" : ""}`}>{l}</Link>)}
      </div>
      <p className="mb-3 text-xs text-slate-500">Every error must be resolved with a note before the batch can be approved: either accepted (with the reason) or fixed (corrected at the source; re-run the batch to confirm the fix).</p>
      {ex.length === 0 ? <Empty>No exceptions.</Empty> : (
        <table className="data">
          <thead><tr><th>Severity</th><th>Code</th><th>Message</th><th>Resolution</th><th>{canResolve ? "Resolve" : "Note"}</th></tr></thead>
          <tbody>
            {ex.map((e) => (
              <tr key={e.id}>
                <td><StatusBadge status={e.severity} /></td>
                <td className="text-xs">{e.code}</td>
                <td className="text-xs">{e.message}{e.invoiceId && <> · <Link className="underline" href={`/invoices/${e.invoiceId}`}>invoice</Link></>}{e.transactionIds.length > 0 && <> · {e.transactionIds.length} transaction(s)</>}</td>
                <td><StatusBadge status={e.resolution} />{e.resolvedBy && <div className="text-[10px] text-slate-500">{e.resolvedBy}, {dt(e.resolvedAt)}</div>}</td>
                <td className="min-w-72">
                  {e.code === "UNCATEGORISED_TRANSACTION" ? (
                    <span className="text-xs">Cannot be accepted. <Link className="underline" href="/reference?tab=split">Add a category rule</Link>, then re-run the batch.</span>
                  ) : canResolve ? (
                    <form action={resolveExceptionAction} className="flex flex-col gap-1">
                      <input type="hidden" name="id" value={e.id} /><input type="hidden" name="batchId" value={id} />
                      <input name="note" className="input text-xs" defaultValue={e.resolutionNote ?? ""} placeholder="Note" />
                      <div className="flex gap-1">
                        {e.resolution === "OPEN" ? (
                          <>
                            <button name="resolution" value="ACCEPTED" className="btn btn-sm">Accept</button>
                            <button name="resolution" value="FIXED" className="btn btn-secondary btn-sm">Fixed</button>
                          </>
                        ) : <button name="resolution" value="OPEN" className="btn btn-secondary btn-sm">Re-open</button>}
                      </div>
                    </form>
                  ) : <span className="text-xs">{e.resolutionNote}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

async function TransactionsTab({ id, catName }: { id: string; catName: Map<string, string> }) {
  const bts = await prisma.batchTransaction.findMany({ where: { batchId: id } });
  const txns = await prisma.fuelTransaction.findMany({ where: { id: { in: bts.map((b) => b.transactionId) } }, orderBy: [{ timestamp: "asc" }, { externalId: "asc" }] });
  const bt = new Map(bts.map((b) => [b.transactionId, b]));
  const matches = await prisma.batchMatch.findMany({ where: { batchId: id }, select: { key: true, status: true, invoiceNumber: true } });
  const mk = new Map(matches.map((m) => [m.key, m]));
  return (
    <Card title={`${txns.length} transactions`}>
      <div className="max-h-[75vh] overflow-auto">
        <table className="data">
          <thead><tr><th>Date</th><th>Time</th><th>Export</th><th>Trans #</th><th>Depot</th><th>Reg</th><th>Vehicle</th><th>Fleet group</th><th>Category</th><th className="num">Litres</th><th className="num">Price</th><th className="num">Amount</th><th>Result</th><th>Invoice</th></tr></thead>
          <tbody>
            {txns.map((t) => {
              const b = bt.get(t.id)!;
              const m = b.matchKey ? mk.get(b.matchKey) : undefined;
              return (
                <tr key={t.id}>
                  <td>{t.businessDate}</td><td>{t.timestamp.slice(11, 16)}</td><td>{t.profileCode}</td><td>{t.externalId}</td><td>{t.depot}</td><td>{t.registration}</td><td>{t.vehicle}</td><td>{t.fleetGroup}</td>
                  <td>{b.categoryId ? catName.get(b.categoryId) ?? b.categoryId : "—"}</td>
                  <td className="num">{fmtL(t.litres)}</td><td className="num">{fmtNum(t.unitPrice, 2)}</td><td className="num">{fmtR(t.amount)}</td>
                  <td>{m ? <StatusBadge status={m.status} /> : <Badge tone={b.bucket === "EXCLUDED" ? "gray" : "red"}>{b.bucket}{b.note ? `: ${b.note}` : ""}</Badge>}</td>
                  <td>{m?.invoiceNumber ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
