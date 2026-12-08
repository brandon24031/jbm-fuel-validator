"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** Sidebar item; the current page is marked. "/" matches only itself. */
export function NavLink({ href, label, count, countTitle }: { href: string; label: string; count?: number; countTitle?: string }) {
  const path = usePathname();
  const active = href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`group flex items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] transition-colors ${active ? "bg-accent/10 font-semibold text-ink" : "text-zinc-600 hover:bg-zinc-900/[0.04] hover:text-ink"}`}
    >
      <span className="flex items-center gap-2">
        <span className={`h-4 w-0.5 rounded-full ${active ? "bg-accent" : "bg-transparent"}`} />
        {label}
      </span>
      {!!count && <span className="num rounded bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-900" title={countTitle}>{count}</span>}
    </Link>
  );
}
