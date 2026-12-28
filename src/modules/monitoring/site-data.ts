import { and, eq, ne, sql } from "drizzle-orm";
import type { SiteData } from "@/core/modules/types";
import {
  baselines, checkResults, checkState, contactProfiles, dnsSpread, domainInfo, expiryState, incidents, reachChecks, renewals, siteCheckSettings, siteProviders, siteState, snapshots, sslInfo,
} from "./schema";

const HISTORY = "Check results";
const DNS = "Domain and DNS records, with their history";
const PAGES = "What was found on the pages";

/** What the checks know about a site. */
export const siteData: SiteData = {
  rows: ({ id, workspaceId }) => [
    { table: checkResults, where: eq(checkResults.siteId, id), what: HISTORY },
    { table: reachChecks, where: eq(reachChecks.siteId, id), what: HISTORY },
    { table: checkState, where: eq(checkState.siteId, id) },
    { table: siteState, where: eq(siteState.siteId, id) },
    { table: siteCheckSettings, where: eq(siteCheckSettings.siteId, id) },
    { table: sslInfo, where: eq(sslInfo.siteId, id) },
    { table: incidents, where: eq(incidents.siteId, id), what: "Incidents" },
    // The date of a domain is shared by the sites on it.
    {
      table: expiryState,
      where: and(eq(expiryState.workspaceId, workspaceId), sql`((${expiryState.kind} = 'ssl' and ${expiryState.refId} = ${id}) or (${expiryState.kind} = 'domain' and ${expiryState.refId} in (
        select s.registrable_domain from sites s where s.id = ${id}::uuid and not exists (select 1 from sites o where o.workspace_id = s.workspace_id and o.id <> s.id and o.registrable_domain = s.registrable_domain))))`)!,
    },
    { table: domainInfo, where: eq(domainInfo.siteId, id), what: DNS },
    { table: siteProviders, where: eq(siteProviders.siteId, id), what: DNS },
    { table: dnsSpread, where: eq(dnsSpread.siteId, id), what: DNS },
    { table: snapshots, where: and(eq(snapshots.siteId, id), eq(snapshots.kind, "dns"))!, what: DNS },
    { table: baselines, where: and(eq(baselines.siteId, id), eq(baselines.kind, "dns"))!, what: DNS },
    { table: snapshots, where: and(eq(snapshots.siteId, id), ne(snapshots.kind, "dns"))!, what: PAGES },
    { table: baselines, where: and(eq(baselines.siteId, id), ne(baselines.kind, "dns"))!, what: PAGES },
    { table: contactProfiles, where: eq(contactProfiles.siteId, id), what: PAGES },
  ],
  // Someone pays for them, so their dates still matter.
  unlink: async (tx, { id }) => void (await tx.update(renewals).set({ siteId: null }).where(eq(renewals.siteId, id))),
  stays: async (ex, { id }) => [{ count: await ex.$count(renewals, eq(renewals.siteId, id)), text: "Renewals. They are only unlinked from this site, and still remind you" }],
};
