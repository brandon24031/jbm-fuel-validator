import { createHash } from "node:crypto";
import { Decimal } from "@/lib/money";
import type { BatchResult } from "./engine";

const jsonSafe = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof Decimal ? x.toFixed() : x)));

/** JSON with object keys sorted at every level (PostgreSQL JSONB does not keep key order). */
export function canonicalJson(v: unknown): string {
  const sort = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sort) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort((x as Record<string, unknown>)[k])])) : x;
  return JSON.stringify(sort(jsonSafe(v)));
}

/** Fingerprint of a full engine result: the same inputs and rules always give the same hash. */
export const resultHash = (r: BatchResult): string => createHash("sha256").update(canonicalJson(r)).digest("hex");
