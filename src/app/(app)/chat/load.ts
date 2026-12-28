import "server-only";
import { notFound } from "next/navigation";
import { createElement } from "react";
import { UserError } from "@/core/errors";
import { can, type CurrentUser } from "@/core/permissions/can";
import { mayDo as mayTicket } from "@/modules/tickets/access";
import { NO_OPEN, openBySite } from "@/modules/tickets/open";
import { OpenBadges } from "@/modules/tickets/ui/open-badges";
import { openChannel } from "@/modules/chat/service";

/** Everything a channel needs on the screen, for its own page and for the tab of its site. */
export async function loadChat(user: CurrentUser, siteId: string | null, m: string | string[] | undefined) {
  const at = typeof m === "string" && /^\d{1,12}$/.test(m) ? Number(m) : undefined;
  try {
    const { channel, start } = await openChannel(user, siteId, at);
    const all = siteId ? await openBySite(user, siteId) : null;
    const open = all && (all[siteId!] ?? NO_OPEN);
    return {
      openTickets: open && { count: open.total, href: `/sites/${siteId}/tickets`, badges: createElement(OpenBadges, { siteId: siteId!, open, short: true }) },
      channel, start, at, me: user.id, tz: user.workspace.timezone,
      mayTicket: siteId ? mayTicket(user, "create", siteId) : can(user, "tickets.create"),
      mayLink: !!siteId && can(user, "links.manage", { siteId }),
      maySave: can(user, "vault.manage", siteId ? { siteId } : undefined),
    };
  } catch (err) {
    if (err instanceof UserError) notFound();
    throw err;
  }
}
