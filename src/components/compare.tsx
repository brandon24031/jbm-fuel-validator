import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, fmtL } from "@/components/ui";
import { LINK_LABEL, type LinkStatus } from "@/lib/compare/tmsMatch";
import { INVOICE_STAGE_LABEL, type InvoiceStage, type Tally } from "@/lib/compare/pipeline";

type Tone = "green" | "amber" | "red" | "blue" | "gray";

export const LINK_TONE: Record<LinkStatus, Tone> = {
  MATCHED: "green",
  MATCHED_DATE: "green",
  MATCHED_SPLIT: "green",
  LITRES_DIFFER: "red",
  NOT_IN_EXPORTS: "red",
  NOT_IN_TMS: "red",
  OTHER_STATION: "gray",
  VEHICLE_NOT_IN_TMS: "gray",
  ORDER_OPEN: "gray",
};

export const INVOICE_TONE: Record<InvoiceStage, Tone> = {
  INVOICED: "green",
  INVOICE_DIFFERS: "red",
  NOT_INVOICED: "amber",
  NO_INVOICES: "gray",
  EXCLUDED: "gray",
  NOT_CHECKED: "red",
};

export const LINK_HELP: Record<LinkStatus, string> = {
  MATCHED: "Same vehicle, same day, litres within the tolerance",
  MATCHED_DATE: "Same vehicle and litres, dates up to the allowed days apart",
  MATCHED_SPLIT: "One fill on one side is 2 or more records on the other",
  LITRES_DIFFER: "Same vehicle, same day, litres further apart than the tolerance",
  NOT_IN_EXPORTS: "TMS fill at an FMS/RPS station, no pump transaction",
  OTHER_STATION: "TMS fill at a station with no FMS/RPS export: nothing to compare with",
  NOT_IN_TMS: "Pump transaction for a TMS vehicle, no TMS fill",
  VEHICLE_NOT_IN_TMS: "Pump transaction for a vehicle the TMS does not track: nothing to compare with",
  ORDER_OPEN: "Subcontractor order with no fill",
};

export function LinkBadge({ status }: { status: LinkStatus }) {
  return <Badge tone={LINK_TONE[status]}>{LINK_LABEL[status]}</Badge>;
}

export function InvoiceBadge({ stage }: { stage: InvoiceStage }) {
  return <Badge tone={INVOICE_TONE[stage]}>{INVOICE_STAGE_LABEL[stage]}</Badge>;
}

const TILE_TONE: Record<Tone, string> = {
  green: "border-l-green-600",
  amber: "border-l-amber-500",
  red: "border-l-red-600",
  blue: "border-l-blue-600",
  gray: "border-l-slate-400",
};

/** A count + litres tile; links to the matching detail list. Zero gaps render quietly. */
export function Tile({ label, help, tone, count, litres, extra, href }: { label: string; help?: string; tone: Tone; count: number; litres?: Tally["litres"] | null; extra?: ReactNode; href?: string }) {
  const quiet = count === 0;
  const body = (
    <div className={`card h-full border-l-4 px-3 py-2.5 ${quiet ? "border-l-slate-200 opacity-70" : TILE_TONE[tone]} ${href ? "hover:bg-slate-50" : ""}`} title={help}>
      <div className="text-xs font-medium text-slate-600">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-2">
        <span className={`num text-xl font-semibold ${!quiet && tone === "red" ? "text-red-700" : !quiet && tone === "amber" ? "text-amber-700" : ""}`}>{count.toLocaleString("en-ZA")}</span>
        {litres != null && <span className="num text-sm text-slate-600">{fmtL(litres)} L</span>}
      </div>
      {extra && <div className="mt-0.5 text-xs text-slate-500">{extra}</div>}
    </div>
  );
  return href ? <Link href={href} className="block">{body}</Link> : body;
}

/** Signed litres, coloured when not zero. */
export function Diff({ v, dp = 2 }: { v: Tally["litres"] | null | undefined; dp?: number }) {
  if (v == null) return <span className="text-slate-400">—</span>;
  const zero = v.toDecimalPlaces(dp).isZero();
  const s = fmtL(v);
  return <span className={zero ? "text-slate-500" : v.isNegative() ? "text-red-700" : "text-amber-700"}>{zero ? "0.00" : v.isNegative() ? s : `+${s}`}</span>;
}
