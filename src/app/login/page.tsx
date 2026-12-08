import Image from "next/image";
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
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <Image src="/brand/autoforce-logo.png" alt="Autoforce" width={490} height={307} priority unoptimized className="mx-auto mb-7 h-auto w-56" />
        <div className="card p-6">
          <h1 className="text-lg font-semibold">JBM Fuel Validator</h1>
          <p className="mb-5 text-sm text-zinc-600">Sign in to continue</p>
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
      </div>
    </main>
  );
}
