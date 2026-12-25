import "server-only";
import { can, type CurrentUser } from "@/core/permissions/can";
import { figmaOn } from "@/modules/links/figma";
import { openPages } from "@/modules/links/redesign";
import { linkOptions } from "@/modules/links/service";
import { ticketChoices } from "@/modules/tickets/service";
import { listAccounts } from "@/modules/vault/service";

/** What the dialogs of the links need from the other modules. Null for people who can't add links. */
export async function linkContext(user: CurrentUser) {
  const options = await linkOptions(user);
  if (!options) return null;
  const [accounts, tickets, pages] = await Promise.all([accountNames(user), ticketChoices(user), openPages(user)]);
  return { ...options, me: user.id, accounts, mayAddAccount: can(user, "vault.manage"), tickets, pages, figma: figmaOn() };
}
export type LinkContext = NonNullable<Awaited<ReturnType<typeof linkContext>>>;

/** Null for people who don't see the accounts. */
export const accountNames = async (user: CurrentUser) => (can(user, "vault.read") ? (await listAccounts(user)).map(({ id, name, provider }) => ({ id, name, provider })) : null);
