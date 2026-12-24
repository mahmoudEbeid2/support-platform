import { CalendarX, Mail, UserPlus } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { can } from "@/core/permissions/can";
import { listRoles } from "@/core/permissions/service";
import { inviteAction, resendInviteAction, revokeInviteAction } from "@/core/users/actions";
import { listInvitations, listMembers } from "@/core/users/service";
import { ActionButton, FormDialog } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Card, Field, Input, Numbers, PageHeader, Select } from "@/ui/kit";
import { UsersTable } from "./users-table";

export const metadata: Metadata = { title: "Users" };

export default async function UsersPage() {
  const user = await requirePage("core.users.manage");
  const [members, invitations, roles, clients] = await Promise.all([
    listMembers(user), listInvitations(user), listRoles(user), can(user, "core.clients.read") ? listClients(user) : [],
  ]);
  const now = new Date();
  return (
    <>
      <PageHeader title="Users" sub="Who can sign in, and what they may do.">
        <FormDialog variant="primary" label="Invite user" icon={<UserPlus />} title="Invite user" description="We email a link that works for 7 days." action={inviteAction} submit="Send invitation">
          <Field label="Email"><Input name="email" type="email" autoComplete="off" required /></Field>
          <Field label="Role">
            <Select name="roleId" defaultValue="" required>
              <option value="" disabled>Choose…</option>
              {roles.filter((r) => user.isOwner || !r.isOwner).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </Field>
          <Field label="Client (optional)" hint="Roles limited to assigned sites also see this client's sites.">
            <Select name="clientId" defaultValue="">
              <option value="">None</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        </FormDialog>
      </PageHeader>
      <div className="space-y-6">
        {invitations.length > 0 && (
          <Card title="Waiting for an answer" hint="People who were invited and haven't joined yet">
            <ul className="divide-y divide-line">
              {invitations.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-2 text-muted"><Mail size={14} aria-hidden /></span>
                    <div className="min-w-0">
                      <p className="type-label wrap-anywhere">{i.email}</p>
                      <div className="type-hint mt-1 flex flex-wrap items-center gap-2 text-muted">
                        <Badge>{i.role}</Badge>
                        {i.client && <span>{i.client}</span>}
                        {i.expiresAt < now ? <Badge tone="warn" icon={CalendarX}>The link expired</Badge> : <span><Numbers>{`Until ${formatDate(i.expiresAt, user.workspace.timezone)}`}</Numbers></span>}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <ActionButton action={resendInviteAction.bind(null, i.id)}>Resend</ActionButton>
                    <ActionButton action={revokeInviteAction.bind(null, i.id)} done="Invitation withdrawn." variant="danger" confirm={`Withdraw the invitation for ${i.email}? The link stops working.`}>Withdraw</ActionButton>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <UsersTable members={members} me={user.id} />
      </div>
    </>
  );
}
