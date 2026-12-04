"use server";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { requirePermission, hashPassword } from "@/lib/server/auth";
import { act, str, flash } from "@/lib/server/action";
import { prisma } from "@/lib/server/db";
import { audit } from "@/lib/server/audit";
import { ALL_PERMISSIONS, type Permission } from "@/lib/permissions";
import { redirect } from "next/navigation";

const tempPassword = () => randomBytes(9).toString("base64url") + "7";

async function adminCount(excludingUserId?: string) {
  return prisma.user.count({ where: { active: true, role: { permissions: { has: "users.manage" } }, id: excludingUserId ? { not: excludingUserId } : undefined } });
}

export async function createUserAction(fd: FormData) {
  let message = "";
  try {
    const actor = await requirePermission("users.manage");
    const username = z.string().min(3).regex(/^[a-z0-9._-]+$/, "username: lower-case letters, digits, . _ - only").parse(str(fd, "username").toLowerCase());
    const displayName = z.string().min(1).parse(str(fd, "displayName"));
    const roleId = z.string().min(1).parse(str(fd, "roleId"));
    const pw = tempPassword();
    const u = await prisma.user.create({ data: { username, displayName, email: str(fd, "email") || null, roleId, passwordHash: await hashPassword(pw), mustChangePassword: true } });
    await audit(actor, "USER_CREATED", "User", u.id, { username, roleId });
    message = `User "${username}" created. Temporary password: ${pw}\nGive it to the user privately; they must change it at first sign-in. It is not shown again.`;
  } catch (e) {
    await flash("error", /Unique constraint/.test(String(e)) ? "That username is taken" : (e as Error).message);
    redirect("/users");
  }
  await flash("ok", message);
  redirect("/users");
}

export async function updateUserAction(fd: FormData) {
  await act(async () => {
    const actor = await requirePermission("users.manage");
    const id = str(fd, "id");
    const roleId = str(fd, "roleId");
    const active = fd.get("active") === "on";
    const role = await prisma.role.findUniqueOrThrow({ where: { id: roleId } });
    if ((!active || !role.permissions.includes("users.manage")) && (await adminCount(id)) === 0) throw new Error("At least one active user must keep user-management rights");
    await prisma.user.update({ where: { id }, data: { displayName: str(fd, "displayName"), email: str(fd, "email") || null, roleId, active, ...(fd.get("unlock") === "on" ? { lockedUntil: null, failedLogins: 0 } : {}) } });
    if (!active) await prisma.session.deleteMany({ where: { userId: id } });
    await audit(actor, "USER_UPDATED", "User", id, { roleId, active });
  }, { ok: "User saved", to: "/users" });
}

export async function resetPasswordAction(fd: FormData) {
  let message = "";
  try {
    const actor = await requirePermission("users.manage");
    const id = str(fd, "id");
    const pw = tempPassword();
    const u = await prisma.user.update({ where: { id }, data: { passwordHash: await hashPassword(pw), mustChangePassword: true, failedLogins: 0, lockedUntil: null } });
    await prisma.session.deleteMany({ where: { userId: id } });
    await audit(actor, "PASSWORD_RESET", "User", id);
    message = `Password for "${u.username}" reset. Temporary password: ${pw}\nIt is not shown again.`;
  } catch (e) {
    await flash("error", (e as Error).message);
    redirect("/users");
  }
  await flash("ok", message);
  redirect("/users");
}

export async function saveRoleAction(fd: FormData) {
  await act(async () => {
    const actor = await requirePermission("roles.manage");
    const id = str(fd, "id");
    const permissions = fd.getAll("permissions").map(String).filter((p): p is Permission => (ALL_PERMISSIONS as string[]).includes(p));
    const data = { name: z.string().min(1).parse(str(fd, "name")), description: str(fd, "description"), permissions };
    if (id) {
      const role = await prisma.role.findUniqueOrThrow({ where: { id } });
      if (role.system) throw new Error("The Admin role cannot be changed");
      if (!permissions.includes("users.manage") && role.permissions.includes("users.manage")) {
        const others = await prisma.user.count({ where: { active: true, roleId: { not: id }, role: { permissions: { has: "users.manage" } } } });
        if (others === 0) throw new Error("At least one active user must keep user-management rights");
      }
      await prisma.role.update({ where: { id }, data });
    } else {
      await prisma.role.create({ data });
    }
    await audit(actor, id ? "ROLE_UPDATED" : "ROLE_CREATED", "Role", id || data.name, data);
  }, { ok: "Role saved", to: "/users#roles" });
}
