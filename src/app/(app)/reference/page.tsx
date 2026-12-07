import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader, Tabs, Badge } from "@/components/ui";
import * as A from "@/app/actions/reference";
import { suggestCategoryRuleAction, suggestDepotMappingAction } from "@/app/actions/assist";
import { listUncategorised } from "@/lib/server/assist";
import { getSetting } from "@/lib/server/settings";

const TABS = [
  ["suppliers", "Suppliers"],
  ["sites", "Sites"],
  ["accounts", "Fleet accounts"],
  ["mappings", "Depot mappings"],
  ["prices", "Contract prices"],
  ["split", "Fuel split"],
  ["profiles", "Export profiles"],
  ["templates", "Invoice templates"],
] as const;

const j = (a: string[]) => a.join(", ");

export default async function ReferencePage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  await requirePagePermission("reference.manage");
  const tab = (await searchParams).tab ?? "suppliers";
  return (
    <>
      <PageHeader title="Reference data" subtitle="How exports and invoices are matched up. Changes apply to batches run afterwards; existing batches keep the data they ran with." />
      <Tabs active={tab} tabs={TABS.map(([k, l]) => ({ key: k, label: l, href: `/reference?tab=${k}` }))} />
      {tab === "suppliers" && <Suppliers />}
      {tab === "sites" && <Sites />}
      {tab === "accounts" && <Accounts />}
      {tab === "mappings" && <Mappings />}
      {tab === "prices" && <Prices />}
      {tab === "split" && <Split />}
      {tab === "profiles" && <JsonConfigs kind="profile" />}
      {tab === "templates" && <JsonConfigs kind="template" />}
    </>
  );
}

async function Suppliers() {
  const rows = await prisma.supplier.findMany({ orderBy: { name: "asc" } });
  const form = (s?: (typeof rows)[number]) => (
    <form action={A.saveSupplierAction} className="grid items-end gap-2 border-b border-slate-100 py-2 md:grid-cols-[1.2fr_2fr_1fr_6rem_5rem_auto]">
      <input type="hidden" name="id" value={s?.id ?? ""} />
      <div><label className="label">Name</label><input name="name" className="input w-full" defaultValue={s?.name} required /></div>
      <div><label className="label">Names as printed on invoices (comma separated)</label><input name="nameAliases" className="input w-full" defaultValue={j(s?.nameAliases ?? [])} /></div>
      <div><label className="label">VAT numbers</label><input name="vatNumbers" className="input w-full" defaultValue={j(s?.vatNumbers ?? [])} /></div>
      <div><label className="label">Decimals</label><input name="amountDecimals" className="input w-full" defaultValue={s?.amountDecimals ?? ""} placeholder="auto" /></div>
      <label className="flex items-center gap-1 pb-1.5 text-sm"><input type="checkbox" name="active" defaultChecked={s?.active ?? true} /> Active</label>
      <button className="btn btn-sm mb-1">{s ? "Save" : "Add"}</button>
    </form>
  );
  return (
    <Card title="Suppliers">
      <p className="mb-2 text-xs text-slate-500">The VAT number on the invoice identifies the supplier; the printed name must not contradict it. Decimals: blank = use what the invoice prints.</p>
      {rows.map((s) => <div key={s.id}>{form(s)}</div>)}
      <div className="mt-3 rounded bg-slate-50 px-2"><div className="pt-2 text-xs font-semibold">New supplier</div>{form()}</div>
    </Card>
  );
}

async function Sites() {
  const [rows, suppliers] = await Promise.all([prisma.site.findMany({ orderBy: [{ needsSetup: "desc" }, { name: "asc" }], include: { mappingRules: { select: { profileCode: true, depotValue: true } } } }), prisma.supplier.findMany({ orderBy: { name: "asc" } })]);
  const form = (s?: (typeof rows)[number]) => (
    <form action={A.saveSiteAction} className="grid items-end gap-2 border-b border-slate-100 py-2 md:grid-cols-[1fr_1fr_1.4fr_1.1fr_1.4fr_5rem_auto]">
      <input type="hidden" name="id" value={s?.id ?? ""} />
      <div><label className="label">Name</label><input name="name" className="input w-full" defaultValue={s?.name} required /></div>
      <div><label className="label">Supplier</label><select name="supplierId" className="input w-full" defaultValue={s?.supplierId} required>{suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
      <div><label className="label">Invoice reference labels (before the date)</label><input name="invoiceReferenceTokens" className="input w-full" defaultValue={j(s?.invoiceReferenceTokens ?? [])} /></div>
      <div><label className="label">Line description tokens</label><input name="invoiceDescriptionTokens" className="input w-full" defaultValue={j(s?.invoiceDescriptionTokens ?? [])} /></div>
      <div><label className="label">TMS station names</label><input name="tmsStationNames" className="input w-full" defaultValue={j(s?.tmsStationNames ?? [])} placeholder="e.g. JBM Kuruman [JBMK]" /></div>
      <label className="flex items-center gap-1 pb-1.5 text-sm"><input type="checkbox" name="active" defaultChecked={s?.active ?? true} /> Active</label>
      <button className="btn btn-sm mb-1">{s ? "Save" : "Add"}</button>
    </form>
  );
  return (
    <Card title="Sites">
      <p className="mb-2 text-xs text-slate-500">A depot or TMS station seen in an import that no site covers gets a new site automatically (marked New), so its fills are never left out. An invoice reference such as &quot;MARKMAN RR - 23/11/2026&quot; is split at the date; the label before it identifies the site. If no label matches, the line description is used. TMS station names (as the TMS export prints them, comma-separated) tell the comparison which TMS station is this site; one TMS station can be several sites (JBM PE is Markman Ranger Road and PE Katanga).</p>
      {rows.map((s) => (
        <div key={s.id} className={s.needsSetup ? "my-2 rounded border border-amber-300 bg-amber-50 px-2" : ""}>
          {s.needsSetup && (
            <div className="flex flex-wrap items-center gap-2 pt-2 text-xs">
              <Badge tone="amber">New</Badge>
              <span>Created automatically for {s.discoveredFrom ?? "imported data"}. Fill in the supplier and invoice labels (and contract prices) and Save, or if it is an existing site, merge it:</span>
              <form action={A.mergeSiteAction} className="flex items-center gap-1">
                <input type="hidden" name="id" value={s.id} />
                <select name="intoId" className="input py-0.5 text-xs" defaultValue="" required>
                  <option value="" disabled>Same place as…</option>
                  {rows.filter((x) => x.id !== s.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
                <button className="btn btn-secondary btn-sm">Merge</button>
              </form>
            </div>
          )}
          {form(s)}
          {s.mappingRules.length > 0 && <div className="-mt-1 pb-1 text-xs text-slate-500">Depots: {s.mappingRules.map((r) => `${r.profileCode} "${r.depotValue}"`).join(", ")}</div>}
        </div>
      ))}
      <div className="mt-3 rounded bg-slate-50 px-2"><div className="pt-2 text-xs font-semibold">New site</div>{form()}</div>
    </Card>
  );
}

async function Accounts() {
  const rows = await prisma.fleetAccount.findMany({ orderBy: { code: "asc" } });
  const form = (a?: (typeof rows)[number]) => (
    <form action={A.saveAccountAction} className="grid items-end gap-2 border-b border-slate-100 py-2 md:grid-cols-[10rem_1fr_2fr_auto]">
      <input type="hidden" name="id" value={a?.id ?? ""} />
      <div><label className="label">Code</label><input name="code" className="input w-full" defaultValue={a?.code} required /></div>
      <div><label className="label">Name</label><input name="name" className="input w-full" defaultValue={a?.name} required /></div>
      <div><label className="label">Customer names as printed on invoices</label><input name="invoiceCustomerAliases" className="input w-full" defaultValue={j(a?.invoiceCustomerAliases ?? [])} /></div>
      <button className="btn btn-sm mb-1">{a ? "Save" : "Add"}</button>
    </form>
  );
  return (
    <Card title="Fleet accounts (how the supplier bills)">
      <p className="mb-2 text-xs text-slate-500">Each invoice is addressed to one account. The customer name on the invoice selects the account. The fleet group in the export (e.g. the RPS Contractor column or the FMS file name) must equal an account code.</p>
      {rows.map((a) => <div key={a.id}>{form(a)}</div>)}
      <div className="mt-3 rounded bg-slate-50 px-2"><div className="pt-2 text-xs font-semibold">New account</div>{form()}</div>
    </Card>
  );
}

async function Mappings() {
  const [rows, sites, accounts, profiles, seen] = await Promise.all([
    prisma.mappingRule.findMany({ orderBy: [{ profileCode: "asc" }, { depotValue: "asc" }] }),
    prisma.site.findMany({ orderBy: { name: "asc" } }),
    prisma.fleetAccount.findMany({ orderBy: { code: "asc" } }),
    prisma.exportProfile.findMany(),
    prisma.fuelTransaction.groupBy({ by: ["profileCode", "depot", "fleetGroup"], _count: true, orderBy: [{ profileCode: "asc" }, { depot: "asc" }] }),
  ]);
  const norm = (s: string | null) => (s ?? "").trim().toUpperCase();
  const isMapped = (p: string, d: string, g: string | null) => rows.some((r) => r.profileCode === p && norm(r.depotValue) === norm(d) && (r.fleetGroup === null || norm(r.fleetGroup) === norm(g)));
  const form = (r?: (typeof rows)[number], preset?: { profileCode: string; depot: string }) => (
    <form action={A.saveMappingAction} className="grid items-end gap-2 border-b border-slate-100 py-2 md:grid-cols-[6rem_1.4fr_9rem_1fr_9rem_5rem_1fr_auto_auto]">
      <input type="hidden" name="id" value={r?.id ?? ""} />
      <div><label className="label">Export</label><select name="profileCode" className="input w-full" defaultValue={r?.profileCode ?? preset?.profileCode}>{profiles.map((p) => <option key={p.code}>{p.code}</option>)}</select></div>
      <div><label className="label">Depot value in export</label><input name="depotValue" className="input w-full" defaultValue={r?.depotValue ?? preset?.depot} required /></div>
      <div><label className="label">Only fleet group</label><select name="fleetGroup" className="input w-full" defaultValue={r?.fleetGroup ?? ""}><option value="">Any</option>{accounts.map((a) => <option key={a.code}>{a.code}</option>)}</select></div>
      <div><label className="label">Site</label><select name="siteId" className="input w-full" defaultValue={r?.siteId ?? ""}><option value="">—</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
      <div><label className="label">Bill to account</label><select name="accountId" className="input w-full" defaultValue={r?.accountId ?? ""}><option value="">Fleet group</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code}</option>)}</select></div>
      <label className="flex items-center gap-1 pb-1.5 text-sm"><input type="checkbox" name="exclude" defaultChecked={r?.exclude} /> Exclude</label>
      <div><label className="label">Exclude reason</label><input name="excludeReason" className="input w-full" defaultValue={r?.excludeReason ?? ""} /></div>
      <button className="btn btn-sm mb-1">{r ? "Save" : "Add"}</button>
      {r ? <button formAction={A.deleteMappingAction} className="btn btn-secondary btn-sm mb-1">Delete</button> : <span />}
    </form>
  );
  const unmapped = seen.filter((s) => !isMapped(s.profileCode, s.depot, s.fleetGroup));
  const ai = (await getSetting("ocr")).assistEnabled;
  return (
    <>
      {unmapped.length > 0 && (
        <Card title={`Depots in imported data with no mapping (${unmapped.length})`}>
          <p className="mb-2 text-xs text-slate-500">These transactions show up as UNMAPPED exceptions and are left out of every total until they are mapped or excluded.</p>
          {unmapped.map((u) => (
            <div key={`${u.profileCode}|${u.depot}|${u.fleetGroup}`}>
              <div className="flex items-center gap-2 pt-2 text-xs">
                <span><Badge tone="amber">{u._count} transactions</Badge> {u.profileCode} · &quot;{u.depot}&quot; · fleet group {u.fleetGroup ?? "none"}</span>
                {ai && (
                  <form action={suggestDepotMappingAction}>
                    <input type="hidden" name="profileCode" value={u.profileCode} /><input type="hidden" name="depot" value={u.depot} /><input type="hidden" name="fleetGroup" value={u.fleetGroup ?? ""} />
                    <button className="btn btn-secondary btn-sm">Suggest with AI</button>
                  </form>
                )}
              </div>
              {form(undefined, { profileCode: u.profileCode, depot: u.depot })}
            </div>
          ))}
        </Card>
      )}
      <Card title="Depot mappings">
        <p className="mb-2 text-xs text-slate-500">Maps the depot in an export (optionally only for one fleet group) to the supplier site, and the account it is billed to. &quot;Bill to: Fleet group&quot; uses the transaction&apos;s own fleet group. A rule for a specific fleet group beats a rule for any group.</p>
        {rows.map((r) => <div key={r.id}>{form(r)}</div>)}
        <div className="mt-3 rounded bg-slate-50 px-2"><div className="pt-2 text-xs font-semibold">New mapping</div>{form()}</div>
      </Card>
    </>
  );
}

async function Prices() {
  const [rows, sites, accounts] = await Promise.all([
    prisma.contractPrice.findMany({ include: { site: true, account: true }, orderBy: [{ siteId: "asc" }, { accountId: "asc" }, { effectiveFrom: "desc" }] }),
    prisma.site.findMany({ orderBy: { name: "asc" } }),
    prisma.fleetAccount.findMany({ orderBy: { code: "asc" } }),
  ]);
  const form = (p?: (typeof rows)[number]) => (
    <form action={A.saveContractPriceAction} className="grid items-end gap-2 border-b border-slate-100 py-2 md:grid-cols-[1fr_1fr_8rem_9rem_9rem_auto_auto]">
      <input type="hidden" name="id" value={p?.id ?? ""} />
      <div><label className="label">Site</label><select name="siteId" className="input w-full" defaultValue={p?.siteId}>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
      <div><label className="label">Account</label><select name="accountId" className="input w-full" defaultValue={p?.accountId}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code}</option>)}</select></div>
      <div><label className="label">Price (R/L)</label><input name="price" className="input w-full text-right" defaultValue={p?.price.toString()} required /></div>
      <div><label className="label">From</label><input type="date" name="effectiveFrom" className="input w-full" defaultValue={p?.effectiveFrom} required /></div>
      <div><label className="label">To (blank = open)</label><input type="date" name="effectiveTo" className="input w-full" defaultValue={p?.effectiveTo ?? ""} /></div>
      <button className="btn btn-sm mb-1">{p ? "Save" : "Add"}</button>
      {p ? <button formAction={A.deleteContractPriceAction} className="btn btn-secondary btn-sm mb-1">Delete</button> : <span />}
    </form>
  );
  return (
    <Card title="Contract prices">
      <p className="mb-2 text-xs text-slate-500">When the price changes, set the end date on the old price and add the new one. Prices for the same site and account may not overlap.</p>
      {rows.map((p) => <div key={p.id}>{form(p)}</div>)}
      <div className="mt-3 rounded bg-slate-50 px-2"><div className="pt-2 text-xs font-semibold">New price</div>{form()}</div>
    </Card>
  );
}

async function Split() {
  const [cats, rules, uncategorised, ocr] = await Promise.all([
    prisma.fuelCategory.findMany({ orderBy: { sortOrder: "asc" } }),
    prisma.categoryRule.findMany({ orderBy: { sortOrder: "asc" } }),
    listUncategorised(),
    getSetting("ocr"),
  ]);
  const catForm = (c?: (typeof cats)[number]) => (
    <form action={A.saveCategoryAction} className="grid items-end gap-2 border-b border-slate-100 py-2 md:grid-cols-[1fr_6rem_auto_auto]">
      <input type="hidden" name="id" value={c?.id ?? ""} />
      <div><label className="label">Category</label><input name="name" className="input w-full" defaultValue={c?.name} required /></div>
      <div><label className="label">Order</label><input name="sortOrder" type="number" className="input w-full" defaultValue={c?.sortOrder ?? cats.length} /></div>
      <button className="btn btn-sm mb-1">{c ? "Save" : "Add"}</button>
      {c ? <button formAction={A.deleteCategoryAction} className="btn btn-secondary btn-sm mb-1">Delete</button> : <span />}
    </form>
  );
  const ruleForm = (r?: (typeof rules)[number]) => (
    <form action={A.saveCategoryRuleAction} className="grid items-end gap-2 border-b border-slate-100 py-2 md:grid-cols-[5rem_9rem_9rem_1fr_1fr_auto_auto]">
      <input type="hidden" name="id" value={r?.id ?? ""} />
      <div><label className="label">Order</label><input name="sortOrder" type="number" className="input w-full" defaultValue={r?.sortOrder ?? (rules.at(-1)?.sortOrder ?? 0) + 1} /></div>
      <div><label className="label">Field</label><select name="field" className="input w-full" defaultValue={r?.field ?? "vehicle"}><option value="fleetGroup">Fleet group</option><option value="vehicle">Vehicle / unit</option><option value="registration">Registration</option><option value="depot">Depot</option></select></div>
      <div><label className="label">Test</label><select name="operator" className="input w-full" defaultValue={r?.operator ?? "startsWith"}><option value="equals">equals</option><option value="startsWith">starts with</option><option value="contains">contains</option></select></div>
      <div><label className="label">Value</label><input name="value" className="input w-full" defaultValue={r?.value} required /></div>
      <div><label className="label">Category</label><select name="categoryId" className="input w-full" defaultValue={r?.categoryId}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      <button className="btn btn-sm mb-1">{r ? "Save" : "Add"}</button>
      {r ? <button formAction={A.deleteCategoryRuleAction} className="btn btn-secondary btn-sm mb-1">Delete</button> : <span />}
    </form>
  );
  return (
    <>
      {uncategorised.length > 0 && (
        <Card title={`Imported fuel no rule covers (${uncategorised.length})`}>
          <p className="mb-2 text-xs text-slate-500">These transactions are Uncategorised: any batch that contains them cannot be approved until a rule covers them. Add a rule below, or ask the AI to draft one.</p>
          <table className="data">
            <thead><tr><th>Fleet group</th><th>Vehicle / unit</th><th className="num">Transactions</th><th className="num">Litres</th><th></th></tr></thead>
            <tbody>
              {uncategorised.map((u) => (
                <tr key={u.key}>
                  <td>{u.fleetGroup ?? "—"}</td><td>{u.vehicle}</td><td className="num">{u.count}</td><td className="num">{u.litres}</td>
                  <td>{ocr.assistEnabled && <form action={suggestCategoryRuleAction}><input type="hidden" name="key" value={u.key} /><button className="btn btn-secondary btn-sm">Suggest a rule with AI</button></form>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Card title="Fuel categories">
        {cats.map((c) => <div key={c.id}>{catForm(c)}</div>)}
        <div className="mt-3 rounded bg-slate-50 px-2"><div className="pt-2 text-xs font-semibold">New category</div>{catForm()}</div>
      </Card>
      <Card title="Category rules">
        <p className="mb-2 text-xs text-slate-500">
          Rules are checked in order; the first that matches decides the category. Comparison ignores case and extra spaces.
          There is no default category: a transaction no rule matches is shown as <strong>Uncategorised</strong> and the batch cannot be approved until a rule covers it.
        </p>
        {rules.map((r) => <div key={r.id}>{ruleForm(r)}</div>)}
        <div className="mt-3 rounded bg-slate-50 px-2"><div className="pt-2 text-xs font-semibold">New rule</div>{ruleForm()}</div>
      </Card>
    </>
  );
}

async function JsonConfigs({ kind }: { kind: "profile" | "template" }) {
  const rows = kind === "profile"
    ? (await prisma.exportProfile.findMany({ orderBy: { code: "asc" } })).map((r) => ({ ...r, sortOrder: 0 }))
    : await prisma.invoiceTemplate.findMany({ orderBy: { sortOrder: "asc" } });
  const form = (r?: (typeof rows)[number]) => (
    <form action={A.saveJsonConfigAction} className="space-y-2 border-b border-slate-200 py-3">
      <input type="hidden" name="kind" value={kind} />
      <div className="flex flex-wrap items-end gap-2">
        <div><label className="label">Code</label><input name="code" className="input" defaultValue={r?.code} readOnly={!!r} required /></div>
        <div><label className="label">Name</label><input name="name" className="input w-72" defaultValue={r?.name} required /></div>
        {kind === "template" && <div><label className="label">Try order</label><input name="sortOrder" type="number" className="input w-20" defaultValue={r?.sortOrder ?? 0} /></div>}
        <label className="flex items-center gap-1 pb-1.5 text-sm"><input type="checkbox" name="active" defaultChecked={r?.active ?? true} /> Active</label>
        <button className="btn btn-sm mb-1">{r ? "Save" : "Add"}</button>
      </div>
      <textarea name="config" className="input h-64 w-full font-mono text-xs" defaultValue={r ? JSON.stringify(r.config, null, 2) : "{}"} spellCheck={false} />
    </form>
  );
  return (
    <Card title={kind === "profile" ? "Export profiles (CSV layouts)" : "Invoice templates (PDF layouts)"}>
      <p className="mb-2 text-xs text-slate-500">
        {kind === "profile"
          ? "An export is recognised by its exact header row. The profile says which column holds each value, which timestamp decides the business day, and how the fleet group is found. To support a new system, copy an existing profile and adjust it."
          : "Templates are tried in order on every PDF page. Labels and column headers must match the printed text. A new supplier layout gets a new template here, without a code change."}
      </p>
      {rows.map((r) => <div key={r.code}>{form(r)}</div>)}
      <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold">Add new</summary>{form()}</details>
    </Card>
  );
}
