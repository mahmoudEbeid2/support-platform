import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { requestResetAction } from "@/core/auth/actions";
import { emailConfigured } from "@/core/notifications/email/config";
import { ActionForm } from "@/ui/form";
import { Field, Input, textLink } from "@/ui/kit";
import { AuthTitle } from "../title";

export const metadata: Metadata = { title: "Forgot password" };

export default async function ForgotPage() {
  // The settings are known when the server runs, not when it is built.
  await connection();
  if (!emailConfigured()) redirect("/login");
  return (
    <>
      <AuthTitle title="Forgot password">We email you a link to choose a new one.</AuthTitle>
      <ActionForm stacked action={requestResetAction} submit="Send link" pendingLabel="Sending…" footer={<Link href="/login" className={textLink}>Back to sign in</Link>}>
        <Field label="Email"><Input name="email" type="email" autoComplete="username" autoFocus required /></Field>
      </ActionForm>
    </>
  );
}
