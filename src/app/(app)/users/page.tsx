import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader, dt, Badge } from "@/components/ui";
import { ConfirmButton } from "@/components/ConfirmButton";
import { PERMISSIONS, ALL_PERMISSIONS } from "@/lib/permissions";
import { createUserAction, updateUserAction, resetPasswordAction, saveRoleAction } from "@/app/actions/users";

export default async function UsersPage() {
  const me = await requirePagePermission("users.manage");
  const [users, roles] = await Promise.all([prisma.user.findMany({ orderBy: { username: "asc" } }), prisma.role.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { users: true } } } })]);
  const roleForm = (r?: (typeof roles)[number]) => (
    <form action={saveRoleAction} className="border-b border-slate-200 py-3">
      <input type="hidden" name="id" value={r?.id ?? ""} />
      <div className="mb-2 flex flex-wrap items-end gap-2">
        <div><label className="label">Role</label><input name="name" className="input" defaultValue={r?.name} required disabled={r?.system} /></div>
        <div className="flex-1"><label className="label">Description</label><input name="description" className="input w-full" defaultValue={r?.description} disabled={r?.system} /></div>
        {r && <span className="pb-1.5 text-xs text-slate-500">{r._count.users} user(s)</span>}
        {!r?.system && me.permissions.has("roles.manage") && <button className="btn btn-sm mb-1">{r ? "Save" : "Add role"}</button>}
      </div>
      <div className="grid gap-1 text-xs md:grid-cols-3">
        {ALL_PERMISSIONS.map((p) => (
          <label key={p} className="flex items-start gap-1.5"><input type="checkbox" name="permissions" value={p} defaultChecked={r?.permissions.includes(p)} disabled={r?.system} /> <span><b>{p}</b>: {PERMISSIONS[p]}</span></label>
        ))}
      </div>
    </form>
  );
  return (
    <>
      <PageHeader title="Users & roles" />
      <Card title="Users">
        <table className="data">
          <thead><tr><th>Username</th><th>Name</th><th>Email</th><th>Role</th><th>Active</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td className="font-medium">{u.username}</td>
                <td colSpan={5}>
                  <form id={`u-${u.id}`} action={updateUserAction} className="flex flex-wrap items-center gap-2">
                    <input type="hidden" name="id" value={u.id} />
                    <input name="displayName" className="input w-44" defaultValue={u.displayName} />
                    <input name="email" className="input w-52" defaultValue={u.email ?? ""} placeholder="email (optional)" />
                    <select name="roleId" className="input" defaultValue={u.roleId}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
                    <label className="flex items-center gap-1"><input type="checkbox" name="active" defaultChecked={u.active} /> Active</label>
                    {u.lockedUntil && u.lockedUntil > new Date() && <label className="flex items-center gap-1"><input type="checkbox" name="unlock" /> Unlock <Badge tone="red">locked</Badge></label>}
                    {u.mustChangePassword && <Badge tone="amber">must change password</Badge>}
                    <button className="btn btn-sm">Save</button>
                  </form>
                </td>
                <td>{dt(u.lastLoginAt)}</td>
                <td>
                  <form action={resetPasswordAction}><input type="hidden" name="id" value={u.id} /><ConfirmButton className="btn btn-secondary btn-sm" message={`Reset the password for ${u.username}? They will be signed out.`}>Reset password</ConfirmButton></form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <form action={createUserAction} className="mt-4 flex flex-wrap items-end gap-2 rounded bg-slate-50 p-3">
          <div><label className="label">Username</label><input name="username" className="input" required /></div>
          <div><label className="label">Name</label><input name="displayName" className="input" required /></div>
          <div><label className="label">Email</label><input name="email" className="input" /></div>
          <div><label className="label">Role</label><select name="roleId" className="input">{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
          <button className="btn">Add user</button>
          <p className="w-full text-xs text-slate-500">A temporary password is generated and shown once. The user must change it at first sign-in.</p>
        </form>
      </Card>
      <Card title="Roles">
        <div id="roles" />
        {roles.map((r) => <div key={r.id}>{roleForm(r)}</div>)}
        {me.permissions.has("roles.manage") && <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold">New role</summary>{roleForm()}</details>}
      </Card>
    </>
  );
}
