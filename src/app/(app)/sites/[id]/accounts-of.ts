import "server-only";
import { can, type CurrentUser } from "@/core/permissions/can";
import { listProviderNamesOf } from "@/modules/monitoring/providers/service";
import { FOUND_ROLES, type AccountKind, type FoundRole } from "@/modules/vault/constants";
import { candidates, foundOf } from "@/modules/vault/match";
import { listAccounts } from "@/modules/vault/service";
import type { SiteAccount } from "@/modules/vault/ui/site-account";

const KIND: Record<FoundRole, AccountKind> = { registrar: "registrar", hosting: "hosting", dns: "dns", email_hosting: "email" };

/** The accounts behind a site: the domain, the hosting, the DNS and the email. Null for people who don't see accounts. */
export async function accountsOf(user: CurrentUser, siteId: string) {
  if (!can(user, "vault.read", { siteId })) return null;
  const manage = can(user, "vault.manage");
  const [mine, all, names] = await Promise.all([listAccounts(user, { siteId }), manage ? listAccounts(user) : [], listProviderNamesOf(user, siteId)]);
  const linked: SiteAccount[] = mine.flatMap((a) => a.sites.filter((s) => s.siteId === siteId).map((s) => ({ role: s.role, linkId: s.id, accountId: a.id, name: a.name, status: a.accessStatus, note: a.accessNote, confirmed: s.confirmed })));
  const found = foundOf(names);
  const choices = Object.fromEntries(FOUND_ROLES.map((role) => {
    const likely = candidates(role, found[role]!, all);
    const pick = (list: typeof all) => list.map(({ id, name, provider }) => ({ id, name, provider }));
    const add = `/accounts?${new URLSearchParams({ add: "1", kind: KIND[role], ...(found[role]![0] && { provider: found[role]![0]! }) })}`;
    return [role, { likely: pick(likely), others: pick(all.filter((a) => !likely.includes(a))), add }];
  })) as Record<FoundRole, { likely: { id: string; name: string; provider: string }[]; others: { id: string; name: string; provider: string }[]; add: string }>;
  return { accounts: mine, linked, found, manage: manage ? choices : null };
}
export type AccountsOf = NonNullable<Awaited<ReturnType<typeof accountsOf>>>;
