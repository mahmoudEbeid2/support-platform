import { sameName } from "@/core/providers/same";
import { FOUND_ROLES, type AccountKind, type FoundRole } from "./constants";

/** Safe for the browser: the form of an account shows its sites while someone types. */

export interface Candidate {
  id: string;
  kind: AccountKind;
  provider: string;
}
/** What we found on a site, for each role the likeliest name first. */
export type Found = Partial<Record<FoundRole, string[]>>;
export interface FoundSite {
  id: string;
  name: string;
  domain: string;
  found: Found;
}

const KIND: Record<FoundRole, AccountKind> = { registrar: "registrar", hosting: "hosting", dns: "dns", email_hosting: "email" };

/** The accounts that could be the one. With two at the same company, the one that is meant for this wins. */
export function candidates<A extends Candidate>(role: FoundRole, names: string[], accounts: A[]): A[] {
  for (const name of names) {
    const there = accounts.filter((a) => a.provider && sameName(a.provider, name));
    const meant = there.filter((a) => a.kind === KIND[role]);
    if (there.length) return meant.length ? meant : there;
  }
  return [];
}

export interface Suggestion {
  site: { id: string; name: string; domain: string };
  roles: FoundRole[];
}

/** The sites that use this account's company and have no account for it yet. */
export function suggest(account: Candidate, others: Candidate[], sites: FoundSite[]): Suggestion[] {
  if (!account.provider.trim()) return [];
  const all = [...others.filter((o) => o.id !== account.id), account];
  return sites.flatMap(({ found, ...site }) => {
    const roles = FOUND_ROLES.filter((r) => found[r] && candidates(r, found[r], all).includes(account));
    return roles.length ? [{ site, roles }] : [];
  });
}

export const foundOf = (names: { registrar: string[]; hosting: string[]; dns: string[]; email: string[] }): Found => ({ registrar: names.registrar, hosting: names.hosting, dns: names.dns, email_hosting: names.email });
