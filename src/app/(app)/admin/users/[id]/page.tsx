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
import { ActionButton, ActionForm } from "@/ui/form";
import { Badge, Card, Field, PageHeader, Select } from "@/ui/kit";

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
        title={<>{member.name || member.email} <Badge tone={member.status === "active" ? "ok" : "neutral"}>{member.status}</Badge></>}
        sub={member.name ? member.email : undefined}
      >
        {member.status === "active" && <ActionButton action={sendResetAction.bind(null, id)} showOk>Send password reset</ActionButton>}
        {!self && (member.status === "active" ? (
          <ActionButton variant="danger" action={setMemberStatusAction.bind(null, id, "disabled")} confirm={`Disable ${member.email}? They are signed out everywhere at once. You can enable them again.`}>Disable</ActionButton>
        ) : (
          <ActionButton action={setMemberStatusAction.bind(null, id, "active")}>Enable</ActionButton>
        ))}
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card title="Role">
          {self ? (
            <p className="text-muted">Your role is {member.role}. You can&apos;t change your own role.</p>
          ) : (
            <ActionForm action={updateMemberAction.bind(null, id)} submit="Save role">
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
            </ActionForm>
          )}
        </Card>
        {seesSites && (
          <Card title="Assigned sites">
            <p className="mb-3 text-muted">
              {member.siteScope === "all" ? "This role already sees every site. Assigning marks who is responsible." : "This role sees only these sites and those of its client."}
            </p>
            {sites.length ? (
              <ActionForm action={setUserSitesAction.bind(null, member.userId)} submit="Save sites">
                <div className="max-h-96 space-y-2 overflow-y-auto">
                  {sites.map((s) => (
                    <label key={s.id} className="flex items-center gap-2">
                      <input type="checkbox" name="site" value={s.id} defaultChecked={assigned.includes(s.id)} />
                      <span>{s.name} <span className="text-muted">{s.domain}</span></span>
                    </label>
                  ))}
                </div>
              </ActionForm>
            ) : <p>No sites yet.</p>}
          </Card>
        )}
      </div>
    </>
  );
}
