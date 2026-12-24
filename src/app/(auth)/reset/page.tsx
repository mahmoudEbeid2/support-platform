import type { Metadata } from "next";
import Link from "next/link";
import { resetPasswordAction } from "@/core/auth/actions";
import { isTokenValid } from "@/core/auth/tokens";
import { emailConfigured } from "@/core/notifications/email/config";
import { ActionForm } from "@/ui/form";
import { Notice, textLink } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";
import { AuthTitle } from "../title";

export const metadata: Metadata = { title: "Choose a password" };

export default async function ResetPage({ searchParams }: PageProps<"/reset">) {
  const token = String((await searchParams).token ?? "");
  if (!(await isTokenValid(token, "reset"))) {
    const email = emailConfigured();
    return (
      <>
        <AuthTitle title="Choose a password" />
        <Notice tone="error">This link is no longer valid.{!email && " Ask an admin for a new one."}</Notice>
        <p className="text-center">{email ? <Link href="/forgot" className={textLink}>Ask for a new one</Link> : <Link href="/login" className={textLink}>Go to sign in</Link>}</p>
      </>
    );
  }
  return (
    <>
      <AuthTitle title="Choose a password">You&apos;ll be signed out everywhere else.</AuthTitle>
      <ActionForm stacked action={resetPasswordAction.bind(null, token)} submit="Save password">
        <PasswordField label="New password" hint="At least 10 characters." name="password" autoComplete="new-password" autoFocus minLength={10} maxLength={200} required />
      </ActionForm>
    </>
  );
}
