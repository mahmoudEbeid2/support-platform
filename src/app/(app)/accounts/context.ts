import "server-only";
import { can, type CurrentUser } from "@/core/permissions/can";
import { allProviders } from "@/core/providers/providers";
import { vaultProblem } from "@/core/secrets/crypto";
import { listProviderNamesBySite } from "@/modules/monitoring/providers/service";
import { foundOf, type FoundSite } from "@/modules/vault/match";
import { accessOptions, listAccounts, withoutAccount } from "@/modules/vault/service";
import type { FormContext } from "@/modules/vault/ui/account-dialog";

/** What we found on every site, in the words of the accounts. */
export const foundSites = async (user: CurrentUser): Promise<FoundSite[]> =>
  (await listProviderNamesBySite(user)).map(({ names, ...site }) => ({ ...site, found: foundOf(names) }));

/** For the form of an account. Null for people who can't change them. */
export async function formContext(user: CurrentUser, accountId?: string): Promise<FormContext | null> {
  if (!can(user, "vault.manage")) return null;
  const [accounts, sites, { people }] = await Promise.all([listAccounts(user), foundSites(user), accessOptions(user)]);
  return {
    providers: allProviders(),
    people: people.map(({ id, name }) => ({ id, name })),
    others: accounts.map(({ id, kind, provider }) => ({ id, kind, provider })),
    sites: await withoutAccount(user, sites, accountId),
    problem: vaultProblem(),
  };
}
