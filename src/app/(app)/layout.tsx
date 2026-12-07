import Link from "next/link";
import { requireUser } from "@/lib/server/auth";
import { readFlash } from "@/lib/server/action";
import { logoutAction } from "@/app/actions/auth";
import { Flash } from "@/components/Flash";
import type { Permission } from "@/lib/permissions";
import { prisma } from "@/lib/server/db";

type NavItem = { href: string; label: string; perm: Permission };
/** In the order of the work: bring the data in, compare, keep the set-up current. */
const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: "Data in",
    items: [
      { href: "/imports", label: "1. TMS, FMS & RPS exports", perm: "reports.view" },
      { href: "/invoices", label: "2. Supplier invoices", perm: "reports.view" },
    ],
  },
  { section: "Compare", items: [{ href: "/", label: "3. Comparison", perm: "reports.view" }] },
  {
    section: "Set-up",
    items: [
      { href: "/reference", label: "Reference data", perm: "reference.manage" },
      { href: "/settings", label: "Settings", perm: "settings.manage" },
      { href: "/users", label: "Users & roles", perm: "users.manage" },
      { href: "/audit", label: "Audit log", perm: "audit.view" },
    ],
  },
  {
    section: "Previous workflow",
    items: [
      { href: "/batches", label: "Validation batches", perm: "reports.view" },
      { href: "/reports", label: "Batch reports", perm: "reports.view" },
      { href: "/assist", label: "AI suggestions", perm: "reference.manage" },
    ],
  },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser({ allowPasswordChange: true });
  const fl = await readFlash();
  const pending = user.permissions.has("invoices.review") ? await prisma.invoice.count({ where: { reviewStatus: "PENDING" } }) : 0;
  const suggestions = user.permissions.has("reference.manage") ? await prisma.aiSuggestion.count({ where: { status: "OPEN" } }) : 0;
  const newSites = user.permissions.has("reference.manage") ? await prisma.site.count({ where: { needsSetup: true } }) : 0;
  const badge: Record<string, number> = { "/invoices": pending, "/assist": suggestions, "/reference": newSites };
  return (
    <div className="flex min-h-screen">
      <aside className="flex w-56 shrink-0 flex-col bg-brand text-white print:hidden">
        <div className="px-4 py-4">
          <div className="text-sm font-semibold">JBM Fuel Validator</div>
        </div>
        <nav className="flex-1 space-y-0.5 px-2 text-sm">
          {!user.mustChangePassword &&
            NAV.map((g) => ({ ...g, items: g.items.filter((n) => user.permissions.has(n.perm)) }))
              .filter((g) => g.items.length)
              .map((g) => (
                <div key={g.section} className="pb-2">
                  <div className="px-2 pt-2 pb-0.5 text-[11px] font-semibold tracking-wide uppercase opacity-60">{g.section}</div>
                  {g.items.map((n) => (
                    <Link key={n.href} href={n.href} className="flex items-center justify-between rounded px-2 py-1.5 hover:bg-white/10">
                      {n.label}
                      {(badge[n.href] ?? 0) > 0 && <span className="rounded bg-amber-400 px-1.5 text-xs font-semibold text-ink" title={n.href === "/reference" ? "New sites to complete" : undefined}>{badge[n.href]}</span>}
                    </Link>
                  ))}
                </div>
              ))}
        </nav>
        <div className="border-t border-white/15 px-4 py-3 text-xs">
          <div className="font-medium">{user.displayName}</div>
          <div className="opacity-70">{user.roleName}</div>
          <div className="mt-2 flex gap-3">
            <Link href="/account/password" className="underline opacity-80 hover:opacity-100">Password</Link>
            <form action={logoutAction}><button className="underline opacity-80 hover:opacity-100">Sign out</button></form>
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-6 py-5">
        {fl && <Flash type={fl.type} message={fl.message} />}
        {children}
      </main>
    </div>
  );
}
