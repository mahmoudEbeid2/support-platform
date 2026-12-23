import type { Metadata } from "next";
import Link from "next/link";
import { requestResetAction } from "@/core/auth/actions";
import { ActionForm } from "@/ui/form";
import { Field, Input, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Forgot password" };

export default function ForgotPage() {
  return (
    <>
      <h1 className="text-xl font-semibold">Forgot password</h1>
      <ActionForm action={requestResetAction} submit="Send link" pendingLabel="Sending…" footer={<Link href="/login" className={textLink}>Back to sign in</Link>}>
        <Field label="Email" hint="We email you a link to choose a new password.">
          <Input name="email" type="email" autoComplete="username" required />
        </Field>
      </ActionForm>
    </>
  );
}
