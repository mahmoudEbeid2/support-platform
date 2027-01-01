import { and, countDistinct, eq, inArray, isNull, ne } from "drizzle-orm";
import { logActivity } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import type { ModuleHooks, SiteData } from "@/core/modules/types";
import type { ProviderNames } from "@/core/providers/providers";
import { sameName } from "@/core/providers/same";
import { FOUND_ROLES } from "./constants";
import { candidates, foundOf } from "./match";
import { mailboxAccess, mailboxCleanups, siteMailboxes, vaultAccounts, vaultAccountSites, vaultEvents, vaultLinkRefusals, vaultShares } from "./schema";

/** One account fits: it is linked, and someone confirms it later. None or several: people choose. */
async function providersKnown(tx: Tx, site: { id: string; workspaceId: string; domain: string }, names: ProviderNames) {
  const accounts = await tx.select({ id: vaultAccounts.id, name: vaultAccounts.name, kind: vaultAccounts.kind, provider: vaultAccounts.provider }).from(vaultAccounts).where(and(eq(vaultAccounts.workspaceId, site.workspaceId), isNull(vaultAccounts.archivedAt), ne(vaultAccounts.provider, "")));
  const links = await tx.select({ id: vaultAccountSites.id, role: vaultAccountSites.role, confirmed: vaultAccountSites.confirmed, accountId: vaultAccountSites.accountId, provider: vaultAccounts.provider, archivedAt: vaultAccounts.archivedAt }).from(vaultAccountSites).innerJoin(vaultAccounts, eq(vaultAccounts.id, vaultAccountSites.accountId)).where(eq(vaultAccountSites.siteId, site.id));
  if (!accounts.length && !links.length) return;
  const refused = await tx.select().from(vaultLinkRefusals).where(eq(vaultLinkRefusals.siteId, site.id));
  const found = foundOf(names);
  for (const role of FOUND_ROLES) {
    const seen = found[role]!;
    // Not known says nothing about what is linked.
    if (!seen.length) continue;
    const now = links.find((l) => l.role === role);
    if (now && !now.archivedAt && (now.confirmed || seen.some((n) => sameName(n, now.provider)))) continue;
    const fits = candidates(role, seen, accounts.filter((a) => !refused.some((r) => r.role === role && r.accountId === a.id)));
    // It moved to another company, and nobody had confirmed the old one.
    if (now && (fits.length === 1 || !now.confirmed)) await tx.delete(vaultAccountSites).where(eq(vaultAccountSites.id, now.id));
    if (fits.length !== 1) continue;
    const [account] = fits;
    const [added] = await tx.insert(vaultAccountSites).values({ workspaceId: site.workspaceId, siteId: site.id, accountId: account!.id, role }).onConflictDoNothing().returning();
    if (added) await logActivity(tx, { workspaceId: site.workspaceId, actor: { id: null, label: "System" }, action: "vault.auto_link", target: { type: "vault_account", id: account!.id, name: account!.name }, data: { site: site.domain, role } });
  }
}

/** The accounts themselves stay, also those only this site used: they still open something. */
const siteData: SiteData = {
  rows({ id }) {
    const boxes = db.select({ id: siteMailboxes.id }).from(siteMailboxes).where(eq(siteMailboxes.siteId, id));
    return [
      { table: vaultAccountSites, where: eq(vaultAccountSites.siteId, id) },
      { table: vaultLinkRefusals, where: eq(vaultLinkRefusals.siteId, id) },
      { table: vaultShares, where: and(eq(vaultShares.itemType, "mailbox"), inArray(vaultShares.itemId, boxes))! },
      { table: mailboxCleanups, where: inArray(mailboxCleanups.mailboxId, boxes) },
      { table: mailboxAccess, where: inArray(mailboxAccess.mailboxId, boxes) },
      { table: siteMailboxes, where: eq(siteMailboxes.siteId, id), what: "Mailboxes, with their passwords" },
    ];
  },
  async stays(ex, { id }) {
    const boxes = ex.select({ id: siteMailboxes.id }).from(siteMailboxes).where(eq(siteMailboxes.siteId, id));
    const [accounts] = await ex.select({ n: countDistinct(vaultAccountSites.accountId) }).from(vaultAccountSites).where(eq(vaultAccountSites.siteId, id));
    const seen = await ex.$count(vaultEvents, and(eq(vaultEvents.itemType, "mailbox"), inArray(vaultEvents.itemId, boxes)));
    return [
      { count: accounts?.n ?? 0, text: "Vault accounts. They are only unlinked from this site" },
      { count: seen, text: "Lines of the vault history: who opened the mailboxes, without passwords" },
    ];
  },
};

export const vaultHooks: ModuleHooks = { key: "vault", providersKnown, siteData };
