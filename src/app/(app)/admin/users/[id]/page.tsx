import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { UserError } from "@/core/errors";
import { can, canEverywhere } from "@/core/permissions/can";
import { listRoles } from "@/core/permissions/service";
import { getUserSiteIds, listSites } from "@/core/sites/service";
import { sendResetAction, setMemberStatusAction, setUserSitesAction, updateMemberAction } from "@/core/users/actions";
import { getMember } from "@/core/users/service";
import { isUuid } from "@/core/validation";
import { Crumb } from "@/ui/crumbs";
import { ActionButton, SettingsForm } from "@/ui/form";
import { Badge, Card, Field, PageHeader, Select } from "@/ui/kit";
import { SitePicker } from "../site-picker";
import { MemberStatus } from "../users-table";

export const metadata: Metadata = { title: "User" };

export default async function UserPage({ params }: PageProps<"/admin/users/[id]">) {
  const user = await requirePage("core.users.manage");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const member = await getMember(user, id).catch((err) => {
    if (err instanceof UserError) notFound();
    throw err;
  });
  const seesSites = canEverywhere(user, "core.sites.read");
  const [roles, clients, sites, assigned] = await Promise.all([
    listRoles(user),
    can(user, "core.clients.read") ? listClients(user) : [],
    seesSites ? listSites(user) : [],
    getUserSiteIds(user, member.userId),
  ]);
  const self = member.userId === user.id;
  return (
    <>
      <Crumb href={`/admin/users/${id}`} name={member.name || member.email} />
      <PageHeader
        title={member.name || member.email}
        sub={<div className="flex flex-wrap items-center gap-2">{member.name && <span className="wrap-anywhere">{member.email}</span>}<Badge>{member.role}</Badge><MemberStatus status={member.status} /></div>}
      >
        {member.status === "active" && <ActionButton action={sendResetAction.bind(null, id)} confirm={`Email ${member.email} a link to choose a new password?`}>Send password reset</ActionButton>}
        {!self && (member.status === "active" ? (
          <ActionButton variant="danger" done="Disabled. They are signed out." action={setMemberStatusAction.bind(null, id, "disabled")} confirm={`Disable ${member.email}? They are signed out everywhere at once. You can enable them again.`}>Disable</ActionButton>
        ) : (
          <ActionButton done="Enabled. They can sign in again." action={setMemberStatusAction.bind(null, id, "active")}>Enable</ActionButton>
        ))}
      </PageHeader>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <Card title="Role">
          {self ? (
            <p className="text-muted">Your role is {member.role}. You can&apos;t change your own role.</p>
          ) : (
            <SettingsForm action={updateMemberAction.bind(null, id)} submit="Save role">
              <Field label="Role" hint="Changing it signs them out everywhere.">
                <Select name="roleId" defaultValue={member.roleId}>
                  {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </Select>
              </Field>
              <Field label="Client">
                <Select name="clientId" defaultValue={member.clientId ?? ""}>
                  <option value="">None</option>
                  {member.clientId && !clients.some((c) => c.id === member.clientId) && <option value={member.clientId}>Current client</option>}
                  {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            </SettingsForm>
          )}
        </Card>
        {seesSites && (
          <Card title="Assigned sites">
            <p className="mb-4 text-muted">
              {member.siteScope === "all" ? "This role already sees every site. Assigning marks who is responsible." : "This role sees only these sites and those of its client."}
            </p>
            {sites.length ? (
              <SettingsForm action={setUserSitesAction.bind(null, member.userId)} submit="Save sites">
                <SitePicker sites={sites.map(({ id, name, domain }) => ({ id, name, domain }))} assigned={assigned} />
              </SettingsForm>
            ) : <p className="text-muted">No sites yet.</p>}
          </Card>
        )}
      </div>
    </>
  );
}
