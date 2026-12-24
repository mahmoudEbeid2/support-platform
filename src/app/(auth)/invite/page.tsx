import type { Metadata } from "next";
import Link from "next/link";
import { acceptInviteAction } from "@/core/auth/actions";
import { emailConfigured } from "@/core/notifications/email/config";
import { getInvitation } from "@/core/users/service";
import { ActionForm } from "@/ui/form";
import { Badge, Field, Input, Notice, textLink } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";
import { AuthTitle } from "../title";

export const metadata: Metadata = { title: "Invitation" };

export default async function InvitePage({ searchParams }: PageProps<"/invite">) {
  const token = String((await searchParams).token ?? "");
  const invite = await getInvitation(token);
  if (!invite) {
    return (
      <>
        <AuthTitle title="Invitation" />
        <Notice tone="error">This invitation is no longer valid. Ask the person who invited you for a new one.</Notice>
        <p className="text-center"><Link href="/login" className={textLink}>Go to sign in</Link></p>
      </>
    );
  }
  // Without emails there are no sign-in links, so a password is the only way back in.
  const email = emailConfigured();
  return (
    <>
      <AuthTitle title={`Join ${invite.workspace}`}>
        <p className="flex flex-wrap items-center gap-2"><span className="wrap-anywhere">{invite.email}</span> <Badge>{invite.role}</Badge></p>
      </AuthTitle>
      {invite.hasAccount && <p className="text-fg-2">You already have an account, so there is nothing to fill in.</p>}
      <ActionForm stacked action={acceptInviteAction.bind(null, token)} submit="Accept invitation" pendingLabel="Joining…">
        {!invite.hasAccount && (
          <>
            <Field label="Your name"><Input name="name" autoComplete="name" maxLength={100} required /></Field>
            <PasswordField
              label={email ? "Password (optional)" : "Password"} hint={`At least 10 characters.${email ? " Leave it empty to sign in with email links." : ""}`}
              name="password" autoComplete="new-password" minLength={10} maxLength={200} required={!email}
            />
          </>
        )}
      </ActionForm>
    </>
  );
}
