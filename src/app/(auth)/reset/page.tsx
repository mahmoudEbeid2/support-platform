import type { Metadata } from "next";
import Link from "next/link";
import { resetPasswordAction } from "@/core/auth/actions";
import { isTokenValid } from "@/core/auth/tokens";
import { ActionForm } from "@/ui/form";
import { Field, Input, Notice, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Choose a password" };

export default async function ResetPage({ searchParams }: PageProps<"/reset">) {
  const token = String((await searchParams).token ?? "");
  return (
    <>
      <h1 className="text-xl font-semibold">Choose a password</h1>
      {(await isTokenValid(token, "reset")) ? (
        <ActionForm action={resetPasswordAction.bind(null, token)} submit="Save password">
          <Field label="New password" hint="At least 10 characters. You'll be signed out everywhere else.">
            <Input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={200} required />
          </Field>
        </ActionForm>
      ) : (
        <>
          <Notice tone="error">This link is no longer valid.</Notice>
          <Link href="/forgot" className={textLink}>Ask for a new one</Link>
        </>
      )}
    </>
  );
}
