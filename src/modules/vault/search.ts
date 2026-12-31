import type { CurrentUser } from "@/core/permissions/can";
import { listMailboxes } from "./mailboxes";
import { listAccounts } from "./service";

/** The accounts and mailboxes for the search at the top. Never anything secret. */
export async function searchVault(user: CurrentUser) {
  const [accounts, boxes] = await Promise.all([listAccounts(user), listMailboxes(user)]);
  return [
    { label: "Accounts", icon: "key", items: accounts.map((a) => ({ href: `/accounts/${a.id}`, label: a.name, hint: a.provider, keywords: a.username })) },
    { label: "Mailboxes", icon: "mail", items: boxes.map((b) => ({ href: `/sites/${b.siteId}/accounts#${b.id}`, label: b.address, hint: b.site, ...(b.canTest && { test: b.id }) })) },
  ];
}
