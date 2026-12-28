import type { CurrentUser } from "@/core/permissions/can";
import { can } from "@/core/permissions/can";
import { getWhere } from "@/modules/monitoring/spread/service";
import { WhereCard } from "@/modules/monitoring/ui/where";
import { openRequests } from "@/modules/tickets/service";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { acceptSpreadAction, attachWhereAction, checkWhereAction } from "./really-down";

/** The card, with the open tickets of the site to attach it to. */
export async function SiteWhere({ user, site }: { user: CurrentUser; site: { id: string; archivedAt: Date | null } }) {
  const resource = { siteId: site.id };
  const may = (p: string) => !site.archivedAt && can(user, p, resource);
  const [where, requests] = await Promise.all([getWhere(user, site.id), may("tickets.read") && may("monitoring.reach") ? openRequests(user, site.id) : null]);
  return (
    <WhereCard
      where={where} checked={where.dns ? <>Checked <RelativeTime date={new Date(where.dns.at)} exact={formatDate(new Date(where.dns.at), user.workspace.timezone)} /></> : "DNS and opening the site, from different countries"}
      check={may("monitoring.reach") ? checkWhereAction.bind(null, site.id, false) : undefined} checkMore={may("monitoring.reach") ? checkWhereAction.bind(null, site.id, true) : undefined}
      accept={may("monitoring.ack") ? acceptSpreadAction.bind(null, site.id) : undefined}
      attach={requests ? attachWhereAction.bind(null, site.id) : undefined} tickets={requests?.open.slice(0, 15).map(({ number, title }) => ({ number, title }))}
    />
  );
}
