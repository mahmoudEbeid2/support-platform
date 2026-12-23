import type { Metadata } from "next";
import { acceptInviteAction } from "@/core/auth/actions";
import { getInvitation } from "@/core/users/service";
import { ActionForm } from "@/ui/form";
import { Field, Input, Notice } from "@/ui/kit";

export const metadata: Metadata = { title: "Invitation" };

export default async function InvitePage({ searchParams }: PageProps<"/invite">) {
  const token = String((await searchParams).token ?? "");
  const invite = await getInvitation(token);
  if (!invite) {
    return (
      <>
        <h1 className="text-xl font-semibold">Invitation</h1>
        <Notice tone="error">This invitation is no longer valid. Ask for a new one.</Notice>
      </>
    );
  }
  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">Join {invite.workspace}</h1>
        <p className="mt-1 text-muted">{invite.email} · {invite.role}</p>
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
