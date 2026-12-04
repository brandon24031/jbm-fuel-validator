"use server";
import { redirect } from "next/navigation";
import { login, logout, requireUser, verifyPassword, hashPassword, validateNewPassword } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { audit } from "@/lib/server/audit";
import { flash, str } from "@/lib/server/action";

export async function loginAction(fd: FormData) {
  const r = await login(str(fd, "username"), String(fd.get("password") ?? ""));
  if (!r.ok) {
    await flash("error", r.error);
    redirect("/login");
  }
  redirect(r.mustChangePassword ? "/account/password" : "/");
}

export async function logoutAction() {
  await logout();
  redirect("/login");
}

export async function changePasswordAction(fd: FormData) {
  const user = await requireUser({ allowPasswordChange: true });
  const current = String(fd.get("current") ?? "");
  const next = String(fd.get("next") ?? "");
  const fail = async (m: string) => {
    await flash("error", m);
    redirect("/account/password");
  };
  if (next !== String(fd.get("confirm") ?? "")) return fail("The new passwords do not match");
  const db = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  if (!(await verifyPassword(db.passwordHash, current))) return fail("The current password is wrong");
  if (next === current) return fail("Choose a password different from the current one");
  const problem = await validateNewPassword(next);
  if (problem) return fail(problem);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(next), mustChangePassword: false } });
  await audit(user, "PASSWORD_CHANGED", "User", user.id);
  await flash("ok", "Password changed");
  redirect("/");
}
