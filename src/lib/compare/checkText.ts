/** What a check says, in one headline and one finding (page and Excel use the same words). Pure. */
import type { Decimal } from "@/lib/money";
import { CONTEXT_HOURS, type Check } from "./checks";
import type { Comparison } from "./pipeline";

export const hm = (ts: string) => ts.slice(11, 16);
const L = (v: Decimal) => `${v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/, " ")} L`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const span = (m: number) => (m < 1 ? "under a minute" : `${m} min`);

export function checkHeadline(ch: Check, c: Pick<Comparison, "tmsById" | "txById">): string {
  switch (ch.kind) {
    case "TMS_PLACES_APART":
      return `${plural(ch.tmsIds.length, "TMS fill")} at ${ch.places.length} stations in ${span(ch.minutes)}`;
    case "PUMP_PLACES_APART":
      return `${plural(ch.systemIds.length, "pump fill")} at ${ch.places.length} depots in ${span(ch.minutes)}`;
    case "TMS_ENTERED_TWICE": {
      const t = c.tmsById.get(ch.tmsIds[0]!)!;
      return `${L(t.litres)} at ${t.station} entered twice, ${span(ch.minutes)} apart`;
    }
    case "ODOMETER_DOWN": {
      const [a, b] = ch.odometers!;
      return `Odometer ${a.toFixed()} then ${b.toFixed()} (${a.minus(b).toFixed()} km lower)`;
    }
  }
}

/** What the other side shows around the check (the pump for a TMS check, the TMS for a pump check). */
export function checkContext(ch: Check, c: Pick<Comparison, "tmsById" | "txById">): string {
  if (ch.kind === "ODOMETER_DOWN") {
    const [p, t] = ch.tmsIds.map((id) => c.tmsById.get(id)!);
    return `Previous fill ${p!.date} at ${p!.station || "no station"}, this fill ${t!.date} at ${t!.station || "no station"}.`;
  }
  if (ch.kind === "PUMP_PLACES_APART") {
    const tms = ch.contextIds.map((id) => c.tmsById.get(id)!);
    return tms.length ? `TMS within ${CONTEXT_HOURS} h: ${tms.map((t) => `${hm(t.dateTime)} ${t.station} ${L(t.litres)}`).join(", ")}.` : "";
  }
  const pump = ch.contextIds.map((id) => c.txById.get(id)!);
  const shown = pump.slice(0, 3).map((t) => `${hm(t.timestamp)} ${t.depot} ${L(t.litres)}`).join(", ");
  return pump.length ? `Pump within ${CONTEXT_HOURS} h: ${shown}${pump.length > 3 ? ` +${pump.length - 3}` : ""}.` : "";
}

/** The conclusion: what the clerk needs to know. */
export function checkConclusion(ch: Check): string {
  if (ch.kind === "ODOMETER_DOWN") return "";
  if (ch.kind === "PUMP_PLACES_APART") return ch.contextIds.length ? "" : `No TMS fill within ${CONTEXT_HOURS} h.`;
  const u = ch.unsupported;
  if (u.count) return `${plural(u.count, "TMS fill")} (${L(u.litres)}) ${u.count === 1 ? "has" : "have"} no pump record.`;
  if (!ch.contextIds.length) return `No pump fill within ${CONTEXT_HOURS} h.`;
  return ch.kind === "TMS_PLACES_APART" ? "Every fill has a pump record, so the TMS stations cannot all be right." : "";
}

export const checkFinding = (ch: Check, c: Pick<Comparison, "tmsById" | "txById">) => [checkContext(ch, c), checkConclusion(ch)].filter(Boolean).join(" ");
