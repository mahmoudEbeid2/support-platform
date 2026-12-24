import { getSiteProviders } from "@/modules/monitoring/providers/service";
import { getSiteRenewals } from "@/modules/monitoring/renewals";
import { SiteProviders } from "@/modules/monitoring/ui/site-providers";
import { SiteRenewals } from "@/modules/monitoring/ui/site-renewals";
import { loadTab } from "../load";

export default async function SiteRenewalsPage({ params }: PageProps<"/sites/[id]/renewals">) {
  const { user, site, tz, may, runs } = await loadTab((await params).id);
  const [renewals, providers] = await Promise.all([getSiteRenewals(user, site.id), getSiteProviders(user, site.id)]);
  const manage = may("monitoring.renewals.manage");
  return (
    <SiteRenewals
      siteId={site.id} data={renewals} registrar={providers.items.find((p) => p.kind === "registrar")!} reseller={providers.reseller} pay={providers.pay} timezone={tz}
      can={{ manage, run: runs && may("core.jobs.run"), accept: may("monitoring.ack") }}
      providers={<SiteProviders siteId={site.id} data={providers} timezone={tz} canManage={manage} />}
    />
  );
}
