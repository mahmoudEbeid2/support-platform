import { getSiteContent } from "@/modules/monitoring/content";
import { SiteContent } from "@/modules/monitoring/ui/site-content";
import { loadSummary, loadTab } from "../load";

export default async function SiteContentPage({ params }: PageProps<"/sites/[id]/content">) {
  const { user, site, tz, may } = await loadTab((await params).id);
  const [data, summary] = await Promise.all([getSiteContent(user, site.id), loadSummary(site.id)]);
  return <SiteContent siteId={site.id} data={data} problems={summary!.problems} at={summary!.at} timezone={tz} canAccept={may("monitoring.ack")} />;
}
