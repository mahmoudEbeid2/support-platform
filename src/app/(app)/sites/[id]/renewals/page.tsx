import { getSiteProviders } from "@/modules/monitoring/providers/service";
import { getSiteRenewals } from "@/modules/monitoring/renewals";
import { SiteRenewals } from "@/modules/monitoring/ui/site-renewals";
import { loadSummary, loadTab } from "../load";

export default async function SiteRenewalsPage({ params }: PageProps<"/sites/[id]/renewals">) {
  const { user, site, tz, may, runs } = await loadTab((await params).id);
  const [renewals, providers, summary] = await Promise.all([getSiteRenewals(user, site.id), getSiteProviders(user, site.id), loadSummary(site.id)]);
  return (
    <SiteRenewals
      siteId={site.id} host={new URL(site.url).hostname} data={renewals} dates={summary!.dates} problems={summary!.problems} providers={providers} timezone={tz}
      can={{ manage: may("monitoring.renewals.manage"), run: runs && may("core.jobs.run"), accept: may("monitoring.ack") }}
    />
  );
}
