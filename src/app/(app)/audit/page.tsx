import Link from "next/link";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader } from "@/components/ui";
import type { Prisma } from "@/generated/prisma/client";

const PAGE = 100;

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ q?: string; user?: string; page?: string }> }) {
  await requirePagePermission("audit.view");
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const where: Prisma.AuditLogWhereInput = {
    ...(sp.user ? { username: sp.user } : {}),
    ...(sp.q ? { OR: [{ action: { contains: sp.q, mode: "insensitive" } }, { entity: { contains: sp.q, mode: "insensitive" } }, { entityId: { contains: sp.q } }] } : {}),
  };
  const [rows, total] = await Promise.all([prisma.auditLog.findMany({ where, orderBy: { at: "desc" }, take: PAGE, skip: (page - 1) * PAGE }), prisma.auditLog.count({ where })]);
  const qs = (p: number) => `/audit?page=${p}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}${sp.user ? `&user=${encodeURIComponent(sp.user)}` : ""}`;
  return (
    <>
      <PageHeader title="Audit log" subtitle={`${total} entries. The log is append-only.`} />
      <Card>
        <form className="mb-3 flex gap-2" action="/audit">
          <input name="q" className="input" placeholder="Action or entity" defaultValue={sp.q} />
          <input name="user" className="input" placeholder="Username" defaultValue={sp.user} />
          <button className="btn btn-secondary">Filter</button>
        </form>
        <table className="data">
          <thead><tr><th>When</th><th>User</th><th>Action</th><th>Entity</th><th>Details</th><th>IP</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id.toString()}>
                <td className="whitespace-nowrap">{r.at.toLocaleString("en-ZA")}</td>
                <td>{r.username ?? "—"}</td>
                <td className="font-medium">{r.action}</td>
                <td className="text-xs">{r.entity}{r.entityId ? ` ${r.entityId}` : ""}</td>
                <td className="max-w-xl text-xs"><code className="break-all">{r.details ? JSON.stringify(r.details).slice(0, 400) : ""}</code></td>
                <td className="text-xs">{r.ip}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-3 flex gap-3 text-sm">
          {page > 1 && <Link className="underline" href={qs(page - 1)}>Newer</Link>}
          {page * PAGE < total && <Link className="underline" href={qs(page + 1)}>Older</Link>}
        </div>
      </Card>
    </>
  );
}
