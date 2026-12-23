import { listClients } from "@/core/clients/service";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { assignableUsers, type getSite } from "@/core/sites/service";

/**
 * Choices for the site form. The current client and team are always included,
 * even when archived, disabled or not listed for this user: otherwise saving
 * would silently remove them.
 */
export async function siteFormOptions(user: CurrentUser, site?: Awaited<ReturnType<typeof getSite>>) {
  const manages = canEverywhere(user, "core.sites.write");
  const [clients, assignable] = await Promise.all([
    manages && can(user, "core.clients.read") ? listClients(user) : [],
    manages ? assignableUsers(user) : [],
  ]);
  const people: { id: string; name: string; email: string }[] = [...assignable];
  const clientOptions = clients.map(({ id, name }) => ({ id, name }));
  const current = site?.client;
  if (current && !clientOptions.some((c) => c.id === current.id)) clientOptions.push(current);
  for (const a of site?.access ?? []) {
    if (!people.some((p) => p.id === a.userId)) people.push({ id: a.userId, name: a.name, email: a.email });
  }
  return {
    clients: manages ? clientOptions : null,
    people: manages ? people : null,
    internal: site ? site.internal : can(user, "core.sites.internal"),
    timezone: user.workspace.timezone,
  };
}
