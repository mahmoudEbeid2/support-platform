import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { codeLoginAction } from "@/core/auth/actions";
import { firstStep } from "@/core/auth/first-step";
import { ActionForm } from "@/ui/form";
import { Field, textLink } from "@/ui/kit";
import { CodeInput } from "@/ui/two-factor";
import { AuthTitle } from "../../title";

export const metadata: Metadata = { title: "Enter your code" };

export default async function CodePage() {
  if (!(await firstStep())) redirect("/login");
  return (
    <>
      <AuthTitle title="Enter your code">Open the authenticator app on your phone.</AuthTitle>
      <ActionForm stacked action={codeLoginAction} submit="Sign in" pendingLabel="Checking…" footer={<Link href="/login" className={textLink}>Back to sign in</Link>}>
        <Field label="Code" hint="The 6 digits of the app, or one of your backup codes."><CodeInput /></Field>
      </ActionForm>
      <p className="type-hint border-t border-line pt-4 text-center text-hint">No phone and no backup codes? Ask an admin to reset your 2FA.</p>
    </>
  );
}
