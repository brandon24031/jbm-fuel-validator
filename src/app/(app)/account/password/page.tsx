import { requireUser } from "@/lib/server/auth";
import { getSetting } from "@/lib/server/settings";
import { Card, PageHeader } from "@/components/ui";
import { changePasswordAction } from "@/app/actions/auth";
import { SubmitButton } from "@/components/SubmitButton";

export default async function PasswordPage() {
  const user = await requireUser({ allowPasswordChange: true });
  const { minPasswordLength } = await getSetting("security");
  return (
    <>
      <PageHeader title="Change password" subtitle={user.mustChangePassword ? "You must set a new password before continuing." : undefined} />
      <Card>
        <p className="mb-4 text-sm text-slate-600">At least {minPasswordLength} characters, with letters and numbers.</p>
        <form action={changePasswordAction} className="max-w-sm space-y-3">
          <div><label className="label">Current password</label><input name="current" type="password" className="input w-full" autoComplete="current-password" required /></div>
          <div><label className="label">New password</label><input name="next" type="password" className="input w-full" autoComplete="new-password" required /></div>
          <div><label className="label">Confirm new password</label><input name="confirm" type="password" className="input w-full" autoComplete="new-password" required /></div>
          <SubmitButton>Change password</SubmitButton>
        </form>
      </Card>
    </>
  );
}
