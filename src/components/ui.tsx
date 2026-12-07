import Link from "next/link";
import type { ReactNode } from "react";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.01em]">{title}</h1>
        {subtitle && <div className="mt-1 text-[13px] text-slate-500">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, children, actions, className = "", flush = false }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={`card mb-5 ${className}`}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-2">
          <h2 className="text-[13px] font-semibold">{title}</h2>
          {actions && <div className="text-xs text-slate-500">{actions}</div>}
        </div>
      )}
      <div className={flush ? "pb-1" : "px-4 pb-4"}>{children}</div>
    </section>
  );
}

const TONES = {
  green: "bg-green-50 text-green-800 ring-green-600/20",
  amber: "bg-amber-50 text-amber-800 ring-amber-600/25",
  red: "bg-red-50 text-red-800 ring-red-600/20",
  blue: "bg-blue-50 text-blue-800 ring-blue-600/20",
  gray: "bg-slate-50 text-slate-600 ring-slate-500/20",
} as const;
export type Tone = keyof typeof TONES;

export function Badge({ tone = "gray", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span title={title} className={`inline-flex items-center rounded px-1.5 py-px text-[11px] font-medium whitespace-nowrap ring-1 ring-inset ${TONES[tone]}`}>{children}</span>;
}

const STATUS_TONE: Record<string, Tone> = {
  MATCHED: "green",
  CONFIRMED: "green",
  APPROVED: "green",
  ACCEPTED: "green",
  FIXED: "green",
  PASSED: "green",
  AGREED: "green",
  APPLIED: "green",
  DISMISSED: "gray",
  DISAGREED: "red",
  PENDING: "amber",
  IN_REVIEW: "amber",
  UNINVOICED: "amber",
  NO_TRANSACTIONS: "amber",
  WARNING: "amber",
  OPEN: "amber",
  QTY_VARIANCE: "red",
  PRICE_VARIANCE: "red",
  AMOUNT_VARIANCE: "red",
  REJECTED: "red",
  ERROR: "red",
  FAILED: "red",
  SUPERSEDED: "gray",
  INFO: "blue",
};

const sentence = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replaceAll("_", " ");
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "gray"}>{sentence(status)}</Badge>;
}

export function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: "green" | "red" | "amber" }) {
  const color = tone === "green" ? "text-green-700" : tone === "red" ? "text-red-700" : tone === "amber" ? "text-amber-700" : "";
  return (
    <div className="card px-4 py-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`tnum mt-1 text-lg font-semibold ${color}`}>{value}</div>
    </div>
  );
}

/** A row of key figures in one panel, separated by hairlines (not a card per figure). */
export function Metrics({ items }: { items: { label: string; value: ReactNode; sub?: ReactNode; tone?: "red" | "amber" | "green"; href?: string }[] }) {
  return (
    <div className="card mb-5 grid grid-cols-2 divide-slate-200 max-lg:gap-y-px lg:grid-cols-4 lg:divide-x">
      {items.map((m) => {
        const color = m.tone === "red" ? "text-red-700" : m.tone === "amber" ? "text-amber-700" : m.tone === "green" ? "text-green-700" : "text-ink";
        const body = (
          <>
            <div className="text-xs text-slate-500">{m.label}</div>
            <div className={`tnum mt-1 text-2xl leading-none font-semibold tracking-[-0.01em] ${color}`}>{m.value}</div>
            {m.sub && <div className="tnum mt-1.5 text-xs text-slate-500">{m.sub}</div>}
          </>
        );
        return m.href ? (
          <Link key={m.label} href={m.href} className="block px-4 py-3.5 transition-colors first:rounded-l-lg last:rounded-r-lg hover:bg-slate-50">{body}</Link>
        ) : (
          <div key={m.label} className="px-4 py-3.5">{body}</div>
        );
      })}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="py-8 text-center text-[13px] text-slate-500">{children}</div>;
}

export function Tabs({ tabs, active }: { tabs: { key: string; label: string; href: string; count?: number; tone?: "red" | "amber" }[]; active: string }) {
  return (
    <div className="mb-4 flex gap-5 overflow-x-auto border-b border-slate-200">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === active ? "page" : undefined}
          className={`-mb-px flex items-center gap-1.5 border-b-2 pt-1 pb-2 text-[13px] whitespace-nowrap transition-colors ${t.key === active ? "border-brand font-semibold text-ink" : "border-transparent text-slate-500 hover:text-ink"}`}
        >
          {t.label}
          {!!t.count && <span className={`tnum rounded px-1.5 text-[11px] font-semibold ${t.tone === "red" ? "bg-red-50 text-red-700" : t.tone === "amber" ? "bg-amber-50 text-amber-800" : "bg-slate-100 text-slate-600"}`}>{t.count.toLocaleString("en-ZA")}</span>}
        </Link>
      ))}
    </div>
  );
}

export const dt = (d: Date | null | undefined) => (d ? d.toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" }) : "—");

/** Decimal-string formatting for display. Values are already exact; this only groups digits. */
export function fmtNum(v: { toString(): string } | null | undefined, dp: number): string {
  if (v == null) return "—";
  const s = v.toString();
  const neg = s.startsWith("-");
  const [i = "0", f = ""] = (neg ? s.slice(1) : s).split(".");
  // Round half-up on the string to dp places (exact; no floating point).
  let digits = (i + (f + "0".repeat(dp + 1)).slice(0, dp + 1)).replace(/^0+(?=\d)/, "");
  const roundUp = Number(digits.at(-1)) >= 5;
  digits = digits.slice(0, -1);
  if (roundUp) {
    const arr = digits.split("").map(Number);
    let k = arr.length - 1;
    while (k >= 0) {
      if (arr[k]! < 9) { arr[k]!++; break; }
      arr[k] = 0;
      k--;
    }
    digits = (k < 0 ? "1" : "") + arr.join("");
  }
  digits = digits.padStart(dp + 1, "0");
  const ip = digits.slice(0, digits.length - dp).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const fp = dp ? "." + digits.slice(digits.length - dp) : "";
  const out = ip + fp;
  return neg && /[1-9]/.test(out) ? "-" + out : out;
}
export const fmtL = (v: { toString(): string } | null | undefined) => fmtNum(v, 2);
export const fmtR = (v: { toString(): string } | null | undefined, dp = 2) => (v == null ? "—" : "R " + fmtNum(v, dp));
