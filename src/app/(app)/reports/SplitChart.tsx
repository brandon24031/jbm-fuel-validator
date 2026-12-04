import { fmtL } from "@/components/ui";
import type { MonthSplitRow } from "@/lib/reports/aggregate";

/**
 * Monthly litres stacked by fuel category. Server-rendered SVG; hover a month for its figures.
 * Colours: validated categorical palette, assigned by the categories' configured order (never by rank).
 * The table under the chart is the accessible / exact view.
 */
export const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
export const UNCAT_COLOR = "#9c9c9c";

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-ZA", { month: "short", year: "2-digit", timeZone: "UTC" });

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((x) => x >= v)!;
}

export function SplitChart({ rows, categories }: { rows: MonthSplitRow[]; categories: { id: string; name: string; color: string }[] }) {
  const W = 760, H = 260, L = 64, R = 12, T = 12, B = 28;
  const plotW = W - L - R, plotH = H - T - B;
  const max = niceMax(Math.max(...rows.map((r) => Number(r.total.litres.toString())), 0));
  const y = (v: number) => T + plotH - (v / max) * plotH;
  const slot = plotW / Math.max(rows.length, 1);
  const barW = Math.min(56, slot * 0.6);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const used = categories.filter((c) => rows.some((r) => r.cells[c.id] && !r.cells[c.id]!.litres.isZero()));

  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Litres per month by fuel category">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#e5e7eb" strokeWidth={1} />
            <text x={L - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize={11} fill="#666666">{t.toLocaleString("en-ZA")}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const cx = L + slot * i + slot / 2;
          let acc = 0;
          const segs = categories
            .map((c) => ({ c, v: Number(r.cells[c.id]?.litres.toString() ?? "0") }))
            .filter((s) => s.v > 0);
          return (
            <g key={r.month}>
              {segs.map((s, k) => {
                const y0 = y(acc), y1 = y(acc + s.v);
                acc += s.v;
                const top = k === segs.length - 1;
                const h = Math.max(y0 - y1 - (top ? 0 : 2), 0.5); // 2px surface gap between stacked segments
                const rx = top ? Math.min(4, h / 2) : 0;
                return top ? (
                  <path key={s.c.id} fill={s.c.color} d={`M${cx - barW / 2},${y1 + h} V${y1 + rx} Q${cx - barW / 2},${y1} ${cx - barW / 2 + rx},${y1} H${cx + barW / 2 - rx} Q${cx + barW / 2},${y1} ${cx + barW / 2},${y1 + rx} V${y1 + h} Z`} />
                ) : (
                  <rect key={s.c.id} x={cx - barW / 2} y={y1 + 2} width={barW} height={h} fill={s.c.color} />
                );
              })}
              <text x={cx} y={H - B + 16} textAnchor="middle" fontSize={11} fill="#666666">{monthLabel(r.month)}{r.provisional ? "*" : ""}</text>
              {/* Hit target: the whole month column. */}
              <rect x={L + slot * i} y={T} width={slot} height={plotH} fill="transparent">
                <title>{`${monthLabel(r.month)}${r.provisional ? " (includes batches in review)" : ""}\n${segs.map((s) => `${s.c.name}: ${fmtL(r.cells[s.c.id]!.litres)} L`).join("\n") || "No validated fuel"}\nTotal: ${fmtL(r.total.litres)} L`}</title>
              </rect>
            </g>
          );
        })}
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="#9ca3af" strokeWidth={1} />
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
        {used.map((c) => (
          <span key={c.id} className="inline-flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: c.color }} />{c.name}</span>
        ))}
        <span className="text-slate-500">Litres. Hover a month for its figures.</span>
      </figcaption>
    </figure>
  );
}
