import type { Metadata } from "next";
import Link from "next/link";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { can } from "@/core/permissions/can";
import { listRoles } from "@/core/permissions/service";
import { inviteAction, resendInviteAction, revokeInviteAction } from "@/core/users/actions";
import { listInvitations, listMembers } from "@/core/users/service";
import { ActionButton, ActionForm } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Card, Field, Input, PageHeader, Select, Table, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Users" };

export default async function UsersPage() {
  const user = await requirePage("core.users.manage");
  const [members, invitations, roles, clients] = await Promise.all([
    listMembers(user), listInvitations(user), listRoles(user), can(user, "core.clients.read") ? listClients(user) : [],
  ]);
  const now = new Date();
  return (
    <div className="space-y-6">
      <PageHeader title="Users" />
      <Card title="Invite someone">
        <ActionForm action={inviteAction} submit="Send invitation" pendingLabel="Sending…" clearOnSuccess>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Email"><Input name="email" type="email" required /></Field>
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
          </div>
        </ActionForm>
      </Card>
      <Table head={["User", "Role", "Client", "Status"]}>
        {members.map((m) => (
          <tr key={m.id}>
            <td>
              <Link href={`/admin/users/${m.id}`} className={textLink}>{m.name || m.email}</Link>
              {m.name && <div className="text-xs text-muted">{m.email}</div>}
            </td>
            <td>{m.role}</td>
            <td>{m.client ?? "–"}</td>
            <td><Badge tone={m.status === "active" ? "good" : "neutral"}>{m.status}</Badge></td>
          </tr>
        ))}
      </Table>
      {invitations.length > 0 && (
        <section>
          <h2 className="mb-3 text-base font-semibold">Pending invitations</h2>
          <Table head={["Email", "Role", "Client", "Expires", ""]}>
            {invitations.map((i) => (
              <tr key={i.id}>
                <td>{i.email}</td>
                <td>{i.role}</td>
                <td>{i.client ?? "–"}</td>
                <td>{i.expiresAt < now ? <Badge tone="warn">expired</Badge> : formatDate(i.expiresAt, user.workspace.timezone)}</td>
                <td>
                  <div className="flex flex-wrap gap-2">
                    <ActionButton action={resendInviteAction.bind(null, i.id)} showOk>Resend</ActionButton>
                    <ActionButton action={revokeInviteAction.bind(null, i.id)} confirm={`Withdraw the invitation for ${i.email}? The link stops working.`}>Withdraw</ActionButton>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        </section>
      )}
    </div>
  );
}
