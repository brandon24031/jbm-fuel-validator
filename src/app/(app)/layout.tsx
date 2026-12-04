import Link from "next/link";
import { requireUser } from "@/lib/server/auth";
import { readFlash } from "@/lib/server/action";
import { logoutAction } from "@/app/actions/auth";
import { Flash } from "@/components/Flash";
import type { Permission } from "@/lib/permissions";
import { prisma } from "@/lib/server/db";

const NAV: { href: string; label: string; perm: Permission }[] = [
  { href: "/", label: "Dashboard", perm: "reports.view" },
  { href: "/imports", label: "Transaction imports", perm: "reports.view" },
  { href: "/invoices", label: "Invoices", perm: "reports.view" },
  { href: "/batches", label: "Validation batches", perm: "reports.view" },
  { href: "/reports", label: "Reports", perm: "reports.view" },
  { href: "/settings", label: "Settings", perm: "settings.manage" },
  { href: "/reference", label: "Reference data", perm: "reference.manage" },
  { href: "/assist", label: "AI suggestions", perm: "reference.manage" },
  { href: "/users", label: "Users & roles", perm: "users.manage" },
  { href: "/audit", label: "Audit log", perm: "audit.view" },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser({ allowPasswordChange: true });
  const fl = await readFlash();
  const pending = user.permissions.has("invoices.review") ? await prisma.invoice.count({ where: { reviewStatus: "PENDING" } }) : 0;
  const suggestions = user.permissions.has("reference.manage") ? await prisma.aiSuggestion.count({ where: { status: "OPEN" } }) : 0;
  return (
    <div className="flex min-h-screen">
      <aside className="flex w-56 shrink-0 flex-col bg-brand text-white print:hidden">
        <div className="px-4 py-4">
          <div className="text-sm font-semibold">JBM Fuel Validator</div>
        </div>
        <nav className="flex-1 space-y-0.5 px-2 text-sm">
          {!user.mustChangePassword &&
            NAV.filter((n) => user.permissions.has(n.perm)).map((n) => (
              <Link key={n.href} href={n.href} className="flex items-center justify-between rounded px-2 py-1.5 hover:bg-white/10">
                {n.label}
                {n.href === "/invoices" && pending > 0 && <span className="rounded bg-amber-400 px-1.5 text-xs font-semibold text-ink">{pending}</span>}
                {n.href === "/assist" && suggestions > 0 && <span className="rounded bg-amber-400 px-1.5 text-xs font-semibold text-ink">{suggestions}</span>}
              </Link>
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
