import { getSiteMonitoring } from "@/modules/monitoring/service";
import { SiteChecksForm } from "@/modules/monitoring/ui/site-checks-form";
import { loadTab } from "../load";

export default async function SiteSettingsPage({ params }: PageProps<"/sites/[id]/settings">) {
  const { user, site } = await loadTab((await params).id, "monitoring.settings");
  // Without `monitoring.read` there is nothing to set.
  await loadTab(site.id);
  return <SiteChecksForm siteId={site.id} data={await getSiteMonitoring(user, site.id)} />;
}
