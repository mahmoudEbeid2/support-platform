import { forbidden, notFound } from "next/navigation";
import { cache } from "react";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { can } from "@/core/permissions/can";
import { getSite } from "@/core/sites/service";
import { isUuid } from "@/core/validation";
import { getSiteSummary } from "@/modules/monitoring/site-summary";

/** Shared by the layout and the tabs of one request. */
export const loadSite = cache(async (id: string) => {
  const user = await requirePage("core.sites.read");
  if (!isUuid(id)) notFound();
  try {
    return { user, site: await getSite(user, id) };
  } catch (err) {
    if (err instanceof UserError) notFound();
    throw err;
  }
});

/** Null for people who don't see the monitoring. */
export const loadSummary = cache(async (id: string) => {
  const { user } = await loadSite(id);
  return can(user, "monitoring.read", { siteId: id }) ? getSiteSummary(user, id) : null;
});

/** For the tabs of the monitoring module. */
export async function loadTab(id: string, permission = "monitoring.read") {
  const { user, site } = await loadSite(id);
  const resource = { siteId: site.id };
  if (!can(user, permission, resource)) forbidden();
  return { user, site, tz: user.workspace.timezone, may: (p: string) => can(user, p, resource), runs: site.status === "active" && !site.archivedAt };
}
