import Link from "next/link";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader, Badge, StatusBadge, dt, Empty } from "@/components/ui";
import { applySuggestionAction, dismissSuggestionAction, recheckSuggestionAction } from "@/app/actions/assist";
import type { CheckResult, InvoiceSetupProposal } from "@/lib/assist/verify";

const KIND_LABEL: Record<string, string> = {
  CATEGORY_RULE: "Fuel category rule",
  DEPOT_MAPPING: "Depot mapping",
  INVOICE_SETUP: "Supplier / site / customer",
  INVOICE_TEMPLATE: "Invoice PDF layout",
  EXPORT_PROFILE: "Export (CSV) format",
};

const FIELD: Record<string, string> = { fleetGroup: "Fleet group", vehicle: "Vehicle / unit", registration: "Registration", depot: "Depot" };
const OP: Record<string, string> = { equals: "equals", startsWith: "starts with", contains: "contains" };

export default async function AssistPage() {
  await requirePagePermission("reference.manage");
  const [open, decided, cats, sites, accounts, suppliers] = await Promise.all([
    prisma.aiSuggestion.findMany({ where: { status: "OPEN" }, orderBy: { createdAt: "desc" } }),
    prisma.aiSuggestion.findMany({ where: { status: { not: "OPEN" } }, orderBy: { decidedAt: "desc" }, take: 30 }),
    prisma.fuelCategory.findMany(),
    prisma.site.findMany(),
    prisma.fleetAccount.findMany(),
    prisma.supplier.findMany(),
  ]);
  const name = (list: { id: string; name: string }[], id: string | null | undefined) => (id ? (list.find((x) => x.id === id)?.name ?? id) : "—");

  function Summary({ kind, proposal, subject }: { kind: string; proposal: unknown; subject: string }) {
    const p = proposal as Record<string, unknown>;
    if (kind === "CATEGORY_RULE") {
      return <p>New rule (added last): <strong>{FIELD[p.field as string]} {OP[p.operator as string]} &quot;{p.value as string}&quot;</strong> → <strong>{name(cats, p.categoryId as string)}</strong></p>;
    }
    if (kind === "DEPOT_MAPPING") {
      const [profileCode, depot] = subject.split("|");
      return <p>{profileCode} depot <strong>&quot;{depot}&quot;</strong>{p.fleetGroup ? ` (fleet group ${p.fleetGroup})` : ""} → site <strong>{name(sites, p.siteId as string)}</strong>, billed to <strong>{p.accountId ? name(accounts, p.accountId as string) : "the transaction's own fleet group"}</strong></p>;
    }
    if (kind === "INVOICE_SETUP") {
      const s = proposal as InvoiceSetupProposal;
      const items: string[] = [];
      if (s.supplier.action === "new") items.push(`Create supplier “${s.supplier.newName}”`);
      const supName = s.supplier.action === "new" ? s.supplier.newName : name(suppliers, s.supplier.supplierId);
      if (s.supplier.addVatNumber) items.push(`Add VAT number ${s.supplier.addVatNumber} to ${supName}`);
      if (s.supplier.addNameAlias) items.push(`Add printed name “${s.supplier.addNameAlias}” to ${supName}`);
      if (s.site.action === "new") items.push(`Create site “${s.site.newName}” for ${supName}`);
      const siteName = s.site.action === "new" ? s.site.newName : name(sites, s.site.siteId);
      if (s.site.addReferenceToken) items.push(`Add invoice reference label “${s.site.addReferenceToken}” to ${siteName}`);
      if (s.site.addDescriptionToken) items.push(`Add line description token “${s.site.addDescriptionToken}” to ${siteName}`);
      if (s.account.addCustomerAlias) items.push(`Add customer name “${s.account.addCustomerAlias}” to account ${name(accounts, s.account.accountId)}`);
      return (
        <>
          <p>Invoice: <Link className="underline" href={`/invoices/${subject}`}>open</Link></p>
          {items.length ? <ul className="list-disc pl-5">{items.map((i) => <li key={i}>{i}</li>)}</ul> : <p>No change proposed.</p>}
        </>
      );
    }
    if (kind === "INVOICE_TEMPLATE") {
      const t = (p.template ?? {}) as { code?: string; name?: string };
      return (
        <>
          <p>New layout <strong>{t.code}</strong> ({t.name}), tried after the existing layouts. Applying it also re-reads the unread pages of that PDF.</p>
          <details className="mt-1"><summary className="cursor-pointer text-xs">Layout definition</summary><pre className="mt-1 max-h-72 overflow-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(p.template, null, 2)}</pre></details>
        </>
      );
    }
    const prof = (p.profile ?? {}) as { code?: string; name?: string; headerSignature?: string[] };
    return (
      <>
        <p>New export format <strong>{prof.code}</strong> ({prof.name}), recognised by the headers: {prof.headerSignature?.join(", ")}. After applying, upload the file again.</p>
        <details className="mt-1"><summary className="cursor-pointer text-xs">Format definition</summary><pre className="mt-1 max-h-72 overflow-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(p.profile, null, 2)}</pre></details>
      </>
    );
  }

  function Checks({ check }: { check: CheckResult }) {
    const icon = { ok: "✓", warn: "!", error: "✗" } as const;
    const color = { ok: "text-green-800", warn: "text-amber-800", error: "text-red-800" } as const;
    return (
      <>
        <ul className="space-y-0.5">
          {check.messages.map((m, i) => <li key={i} className={color[m.level]}><span className="inline-block w-4 font-bold">{icon[m.level]}</span>{m.text}</li>)}
        </ul>
        {check.preview && check.preview.length > 1 && (
          <div className="mt-2 max-h-72 overflow-auto">
            <table className="data">
              <thead><tr>{check.preview[0]!.map((h) => <th key={h}>{h}</th>)}</tr></thead>
              <tbody>{check.preview.slice(1).map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody>
            </table>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="AI suggestions"
        subtitle="Set-up the AI drafted for things the system has not seen before. Nothing is changed until a person applies it, and only a suggestion that passes every check can be applied."
      />
      {open.length === 0 ? (
        <Card><Empty>No open suggestions. Ask for one from an unmapped depot or uncategorised vehicle (Reference data), an unrecognised invoice, an unreadable invoice page, or an unrecognised export file.</Empty></Card>
      ) : (
        open.map((s) => {
          const check = s.check as unknown as CheckResult;
          return (
            <div key={s.id} id={`s-${s.id}`} className="scroll-mt-4">
              <Card title={s.title} actions={<Badge tone={check.ok ? "green" : "red"}>{check.ok ? "Passes checks" : "Fails checks"}</Badge>}>
                <div className="grid gap-4 text-sm lg:grid-cols-2">
                  <div className="space-y-2">
                    <div className="text-xs text-slate-500">{KIND_LABEL[s.kind] ?? s.kind} · drafted by {s.model} for {s.createdBy}, {dt(s.createdAt)}</div>
                    <Summary kind={s.kind} proposal={s.proposal} subject={s.subject} />
                    <div><div className="label">The AI&apos;s reasoning</div><p className="text-slate-700">{s.reasoning}</p></div>
                  </div>
                  <div><div className="label">System checks (run with the change in place)</div><Checks check={check} /></div>
                </div>
                <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
                  <form action={applySuggestionAction}><input type="hidden" name="id" value={s.id} /><button className="btn" disabled={!check.ok}>Apply</button></form>
                  <form action={recheckSuggestionAction}><input type="hidden" name="id" value={s.id} /><button className="btn btn-secondary">Check again</button></form>
                  <form action={dismissSuggestionAction} className="flex items-end gap-2">
                    <input type="hidden" name="id" value={s.id} />
                    <input name="note" className="input w-64" placeholder="Why it is wrong (optional)" />
                    <button className="btn btn-secondary">Dismiss</button>
                  </form>
                </div>
                {!check.ok && <p className="mt-2 text-xs text-slate-600">It cannot be applied as drafted. Dismiss it and make the change by hand under Reference data, or ask the AI again.</p>}
              </Card>
            </div>
          );
        })
      )}
      {decided.length > 0 && (
        <Card title="Recently decided">
          <table className="data">
            <thead><tr><th>Suggestion</th><th>Type</th><th>Outcome</th><th>By</th><th>Note</th></tr></thead>
            <tbody>
              {decided.map((s) => (
                <tr key={s.id} id={`s-${s.id}`}>
                  <td>{s.title}</td><td>{KIND_LABEL[s.kind] ?? s.kind}</td><td><StatusBadge status={s.status} /></td>
                  <td>{s.decidedBy}, {dt(s.decidedAt)}</td><td>{s.decideNote}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
