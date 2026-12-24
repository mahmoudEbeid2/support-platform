import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { passwordLoginAction, requestMagicAction } from "@/core/auth/actions";
import { safeNext } from "@/core/auth/safe-next";
import { getUser } from "@/core/auth/session";
import { ActionForm } from "@/ui/form";
import { Field, Input, Notice, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next, reset } = await searchParams;
  if (await getUser()) redirect(safeNext(next));
  return (
    <>
      <h1 className="type-title">Sign in</h1>
      {reset && <Notice tone="ok">Your password was changed. Sign in with the new one.</Notice>}
      <ActionForm action={passwordLoginAction} submit="Sign in" pendingLabel="Signing in…" footer={<Link href="/forgot" className={textLink}>Forgot password?</Link>}>
        <input type="hidden" name="next" value={safeNext(next)} />
        <Field label="Email"><Input name="email" type="email" autoComplete="username" autoFocus required /></Field>
        <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
      </ActionForm>
      <div className="border-t border-line pt-6">
        <ActionForm variant="secondary" action={requestMagicAction} submit="Email me a link" pendingLabel="Sending…">
          <Field label="Or sign in without a password" hint="We email you a link that works once.">
            <Input name="email" type="email" autoComplete="username" placeholder="you@company.com" required />
          </Field>
        </ActionForm>
      </div>
    </>
  );
}
