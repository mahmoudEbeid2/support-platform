import { getSiteContent } from "@/modules/monitoring/content";
import { SiteContent } from "@/modules/monitoring/ui/site-content";
import { loadTab } from "../load";

export default async function SiteContentPage({ params }: PageProps<"/sites/[id]/content">) {
  const { user, site, tz, may } = await loadTab((await params).id);
  return <SiteContent siteId={site.id} data={await getSiteContent(user, site.id)} timezone={tz} canAccept={may("monitoring.ack")} />;
}
