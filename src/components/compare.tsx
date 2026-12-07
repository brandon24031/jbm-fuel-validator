import { Badge, fmtL, type Tone } from "@/components/ui";
import { LINK_LABEL, type LinkStatus } from "@/lib/compare/tmsMatch";
import { INVOICE_STAGE_LABEL, type InvoiceStage, type Tally } from "@/lib/compare/pipeline";
import { CHECK_LABEL, type CheckKind } from "@/lib/compare/checks";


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

/** A check (checks.ts): amber, it needs a look; the headline says what. */
export function CheckBadge({ kind }: { kind: CheckKind }) {
  return <Badge tone="amber" title={CHECK_HELP[kind]}>{CHECK_LABEL[kind]}</Badge>;
}

export const CHECK_HELP: Record<CheckKind, string> = {
  TMS_PLACES_APART: "The TMS has this vehicle filling at different places closer together in time than it can drive",
  PUMP_PLACES_APART: "The pump records have this vehicle filling at different depots closer together in time than it can drive",
  TMS_ENTERED_TWICE: "The same fill (station and litres) twice in the TMS minutes apart, and the pump does not have both",
  ODOMETER_DOWN: "The odometer is lower than at the vehicle's previous fill",
};

/** Signed litres, coloured when not zero. */
export function Diff({ v, dp = 2 }: { v: Tally["litres"] | null | undefined; dp?: number }) {
  if (v == null) return <span className="text-slate-400">—</span>;
  const zero = v.toDecimalPlaces(dp).isZero();
  const s = fmtL(v);
  return <span className={zero ? "text-slate-500" : v.isNegative() ? "text-red-700" : "text-amber-700"}>{zero ? "0.00" : v.isNegative() ? s : `+${s}`}</span>;
}
