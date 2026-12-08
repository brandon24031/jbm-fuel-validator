import Link from "next/link";
import Image from "next/image";
import { requireUser } from "@/lib/server/auth";
import { readFlash } from "@/lib/server/action";
import { logoutAction } from "@/app/actions/auth";
import { Flash } from "@/components/Flash";
import { NavLink } from "@/components/NavLink";
import type { Permission } from "@/lib/permissions";
import { prisma } from "@/lib/server/db";

type NavItem = { href: string; label: string; perm: Permission };
const NAV: { section: string | null; items: NavItem[] }[] = [
  {
    section: null,
    items: [
      { href: "/", label: "Comparison", perm: "reports.view" },
      { href: "/imports", label: "Imports", perm: "reports.view" },
      { href: "/invoices", label: "Invoices", perm: "reports.view" },
      { href: "/reports", label: "Reports", perm: "reports.view" },
    ],
  },
  {
    section: "Set-up",
    items: [
      { href: "/reference", label: "Reference data", perm: "reference.manage" },
      { href: "/settings", label: "Settings", perm: "settings.manage" },
      { href: "/users", label: "Users & roles", perm: "users.manage" },
      { href: "/audit", label: "Audit log", perm: "audit.view" },
    ],
  },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser({ allowPasswordChange: true });
  const fl = await readFlash();
  const pending = user.permissions.has("invoices.review") ? await prisma.invoice.count({ where: { reviewStatus: "PENDING" } }) : 0;
  const newSites = user.permissions.has("reference.manage") ? await prisma.site.count({ where: { needsSetup: true } }) : 0;
  const badge: Record<string, { n: number; title: string }> = { "/invoices": { n: pending, title: "Invoices to review" }, "/reference": { n: newSites, title: "New sites to set up" } };
  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 flex h-dvh w-52 shrink-0 flex-col border-r border-zinc-200 bg-white print:hidden">
        <Link href="/" className="block px-4 pt-5 pb-5">
          <Image src="/brand/autoforce-logo-compact.png" alt="Autoforce" width={490} height={269} priority unoptimized className="h-auto w-36" />
          <span className="mt-2.5 block text-[12px] font-semibold tracking-tight text-zinc-600">JBM Fuel Validator</span>
        </Link>
        <nav className="flex-1 space-y-4 overflow-y-auto px-2">
          {!user.mustChangePassword &&
            NAV.map((g) => ({ ...g, items: g.items.filter((n) => user.permissions.has(n.perm)) }))
              .filter((g) => g.items.length)
              .map((g) => (
                <div key={g.section ?? "main"} className="space-y-0.5">
                  {g.section && <div className="px-2.5 pb-1 text-[11px] font-medium text-zinc-400">{g.section}</div>}
                  {g.items.map((n) => <NavLink key={n.href} href={n.href} label={n.label} count={badge[n.href]?.n} countTitle={badge[n.href]?.title} />)}
                </div>
              ))}
        </nav>
        <div className="border-t border-zinc-200 px-4 py-3 text-xs">
          <div className="font-medium text-ink">{user.displayName}</div>
          <div className="text-zinc-500">{user.roleName}</div>
          <div className="mt-2 flex gap-3 text-zinc-500">
            <Link href="/account/password" className="hover:text-ink">Password</Link>
            <form action={logoutAction}><button className="hover:text-ink">Sign out</button></form>
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-7 py-6">
        <div className="mx-auto max-w-[1600px]">
          {fl && <Flash type={fl.type} message={fl.message} />}
          {children}
        </div>
      </main>
    </div>
  );
}
