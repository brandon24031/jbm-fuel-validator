import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { hash, verify } from "@node-rs/argon2";
import type { Permission } from "@/lib/permissions";
import { prisma } from "./db";
import { getSetting } from "./settings";
import { audit } from "./audit";

const COOKIE = "fv_session";

export interface CurrentUser {
  id: string;
  username: string;
  displayName: string;
  roleName: string;
  permissions: Set<Permission>;
  mustChangePassword: boolean;
}

export class ForbiddenError extends Error {
  constructor(permission: string) {
    super(`You do not have permission: ${permission}`);
    this.name = "ForbiddenError";
  }
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function hashPassword(password: string): Promise<string> {
  return hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function verifyPassword(hashed: string, password: string): Promise<boolean> {
  try {
    return await verify(hashed, password);
  } catch {
    return false;
  }
}

export async function validateNewPassword(password: string): Promise<string | null> {
  const { minPasswordLength } = await getSetting("security");
  if (password.length < minPasswordLength) return `Password must be at least ${minPasswordLength} characters`;
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return "Password must contain letters and numbers";
  return null;
}

async function clientIp(): Promise<string | null> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? null;
}

export async function getIp() {
  return clientIp();
}

export type LoginResult = { ok: true; mustChangePassword: boolean } | { ok: false; error: string };

export async function login(username: string, password: string): Promise<LoginResult> {
  const sec = await getSetting("security");
  const ip = await clientIp();
  const user = await prisma.user.findUnique({ where: { username: username.trim().toLowerCase() } });
  const generic = "Invalid username or password";
  if (!user || !user.active) {
    await audit(null, "LOGIN_FAILED", "User", null, { username }, ip);
    return { ok: false, error: generic };
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    await audit({ id: user.id, username: user.username }, "LOGIN_LOCKED", "User", user.id, undefined, ip);
    return { ok: false, error: `Account locked until ${user.lockedUntil.toLocaleTimeString("en-ZA")}` };
  }
  if (!(await verifyPassword(user.passwordHash, password))) {
    const failed = user.failedLogins + 1;
    const lock = failed >= sec.maxFailedLogins;
    await prisma.user.update({
      where: { id: user.id },
      data: { failedLogins: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + sec.lockoutMinutes * 60_000) : null },
    });
    await audit({ id: user.id, username: user.username }, lock ? "ACCOUNT_LOCKED" : "LOGIN_FAILED", "User", user.id, undefined, ip);
    return { ok: false, error: generic };
  }

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sec.sessionHours * 3_600_000);
  const h = await headers();
  await prisma.$transaction([
    prisma.session.create({ data: { id: sha256(token), userId: user.id, expiresAt, ip, userAgent: h.get("user-agent")?.slice(0, 300) ?? null } }),
    prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } }),
    prisma.session.deleteMany({ where: { userId: user.id, expiresAt: { lt: new Date() } } }),
  ]);
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    expires: expiresAt,
  });
  await audit({ id: user.id, username: user.username }, "LOGIN", "User", user.id, undefined, ip);
  return { ok: true, mustChangePassword: user.mustChangePassword };
}

export async function logout() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) {
    const session = await prisma.session.findUnique({ where: { id: sha256(token) }, include: { user: true } });
    await prisma.session.deleteMany({ where: { id: sha256(token) } });
    if (session) await audit({ id: session.user.id, username: session.user.username }, "LOGOUT", "User", session.user.id);
  }
  jar.delete(COOKIE);
}

export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const session = await prisma.session.findUnique({ where: { id: sha256(token) }, include: { user: { include: { role: true } } } });
  if (!session || session.expiresAt < new Date() || !session.user.active) return null;
  const u = session.user;
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    roleName: u.role.name,
    permissions: new Set(u.role.permissions as Permission[]),
    mustChangePassword: u.mustChangePassword,
  };
});

/** For pages: redirect to login if signed out, to password change if required. */
export async function requireUser(opts: { allowPasswordChange?: boolean } = {}): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword && !opts.allowPasswordChange) redirect("/account/password");
  return user;
}

/** For pages: render only for users holding the permission. */
export async function requirePagePermission(permission: Permission): Promise<CurrentUser> {
  const user = await requireUser();
  if (!user.permissions.has(permission)) redirect("/?denied=" + encodeURIComponent(permission));
  return user;
}

/** For server actions and route handlers: throws when not permitted (server is the authority). */
export async function requirePermission(permission: Permission): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) throw new ForbiddenError("signed in");
  if (user.mustChangePassword) throw new ForbiddenError("password change required first");
  if (!user.permissions.has(permission)) throw new ForbiddenError(permission);
  return user;
}
