import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/server/auth";
import { readFlash } from "@/lib/server/action";
import { loginAction } from "@/app/actions/auth";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";

export default async function LoginPage() {
  if (await getCurrentUser()) redirect("/");
  const fl = await readFlash();
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="card w-full max-w-sm p-6">
        <h1 className="text-lg font-semibold">JBM Fuel Validator</h1>
        <p className="mb-5 text-sm text-slate-600">Sign in to continue</p>
        {fl && <Flash type={fl.type} message={fl.message} />}
        <form action={loginAction} className="space-y-3">
          <div>
            <label className="label" htmlFor="username">Username</label>
            <input id="username" name="username" className="input w-full" autoComplete="username" required autoFocus />
          </div>
          <div>
            <label className="label" htmlFor="password">Password</label>
            <input id="password" name="password" type="password" className="input w-full" autoComplete="current-password" required />
          </div>
          <SubmitButton className="btn w-full justify-center" pendingText="Signing in…">Sign in</SubmitButton>
        </form>
      </div>
    </main>
  );
}
