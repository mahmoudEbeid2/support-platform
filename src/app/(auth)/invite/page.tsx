import type { Metadata } from "next";
import Link from "next/link";
import { acceptInviteAction } from "@/core/auth/actions";
import { getInvitation } from "@/core/users/service";
import { ActionForm } from "@/ui/form";
import { Badge, Field, Input, Notice, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Invitation" };

export default async function InvitePage({ searchParams }: PageProps<"/invite">) {
  const token = String((await searchParams).token ?? "");
  const invite = await getInvitation(token);
  if (!invite) {
    return (
      <>
        <h1 className="type-title">Invitation</h1>
        <Notice tone="error">This invitation is no longer valid. Ask the person who invited you for a new one.</Notice>
        <Link href="/login" className={textLink}>Go to sign in</Link>
      </>
    );
  }
  return (
    <>
      <div>
        <h1 className="type-title">Join {invite.workspace}</h1>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-muted"><span className="wrap-anywhere">{invite.email}</span> <Badge>{invite.role}</Badge></p>
        {invite.hasAccount && <p className="mt-4 text-fg-2">You already have an account, so there is nothing to fill in.</p>}
      </div>
      <ActionForm action={acceptInviteAction.bind(null, token)} submit="Accept invitation" pendingLabel="Joining…">
        {!invite.hasAccount && (
          <>
            <Field label="Your name"><Input name="name" autoComplete="name" maxLength={100} required /></Field>
            <Field label="Password (optional)" hint="At least 10 characters. Leave it empty to sign in with email links.">
              <Input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={200} />
            </Field>
          </>
        )}
      </ActionForm>
    </>
  );
}
