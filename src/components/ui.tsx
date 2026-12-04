import Link from "next/link";
import type { ReactNode } from "react";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold">{title}</h1>
        {subtitle && <div className="mt-0.5 text-sm text-slate-600">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, children, actions, className = "" }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`card mb-5 ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          {actions}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

const TONES = {
  green: "bg-green-100 text-green-800",
  amber: "bg-amber-100 text-amber-800",
  red: "bg-red-100 text-red-800",
  blue: "bg-blue-100 text-blue-800",
  gray: "bg-slate-100 text-slate-700",
} as const;

export function Badge({ tone = "gray", children }: { tone?: keyof typeof TONES; children: ReactNode }) {
  return <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ${TONES[tone]}`}>{children}</span>;
}

const STATUS_TONE: Record<string, keyof typeof TONES> = {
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

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "gray"}>{status.replaceAll("_", " ")}</Badge>;
}

export function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: "green" | "red" | "amber" }) {
  const color = tone === "green" ? "text-green-700" : tone === "red" ? "text-red-700" : tone === "amber" ? "text-amber-700" : "";
  return (
    <div className="card px-4 py-3">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className={`num mt-1 text-left text-lg font-semibold ${color}`}>{value}</div>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="py-6 text-center text-sm text-slate-500">{children}</div>;
}

export function Tabs({ tabs, active }: { tabs: { key: string; label: string; href: string }[]; active: string }) {
  return (
    <div className="mb-4 flex gap-1 border-b border-slate-300">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${t.key === active ? "border-brand font-semibold text-brand" : "border-transparent text-slate-600 hover:text-ink"}`}
        >
          {t.label}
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
