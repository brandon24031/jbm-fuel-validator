import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ZodError } from "zod";

export const FLASH_COOKIE = "fv_flash";

export async function flash(type: "ok" | "error", message: string) {
  (await cookies()).set(FLASH_COOKIE, encodeURIComponent(JSON.stringify({ type, message })), { path: "/", maxAge: 60, sameSite: "lax" });
}

export async function readFlash(): Promise<{ type: "ok" | "error"; message: string } | null> {
  const raw = (await cookies()).get(FLASH_COOKIE)?.value;
  if (!raw) return null;
  try {
    return JSON.parse(decodeURIComponent(raw));
  } catch {
    return null;
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof ZodError) return e.issues.map((i) => `${i.path.join(".") || "value"}: ${i.message}`).join("; ");
  if (e instanceof Error) return e.message;
  return String(e);
}

/**
 * Run a server-action body, flash the outcome and redirect.
 * `fn` may return a different redirect target (e.g. a new record's page).
 */
export async function act(fn: () => Promise<string | void>, opts: { ok: string; to: string; errorTo?: string }): Promise<never> {
  let to = opts.to;
  try {
    const r = await fn();
    if (typeof r === "string") to = r;
    await flash("ok", opts.ok);
  } catch (e) {
    await flash("error", errorMessage(e));
    to = opts.errorTo ?? opts.to;
  }
  redirect(to);
}

export const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
export const list = (fd: FormData, k: string) =>
  str(fd, k)
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
