import { getContactInfo } from "@/modules/monitoring/contact/service";
import { getSiteContent } from "@/modules/monitoring/content";
import { ContactCard } from "@/modules/monitoring/ui/contact-card";
import { SiteContent } from "@/modules/monitoring/ui/site-content";
import { loadSummary, loadTab } from "../load";

export default async function SiteContentPage({ params }: PageProps<"/sites/[id]/content">) {
  const { user, site, tz, may } = await loadTab((await params).id);
  const [data, summary, contact] = await Promise.all([getSiteContent(user, site.id), loadSummary(site.id), getContactInfo(user, site.id)]);
  return <SiteContent contact={<ContactCard siteId={site.id} info={contact} timezone={tz} canRun={may("core.jobs.run")} />} siteId={site.id} data={data} problems={summary!.problems} at={summary!.at} timezone={tz} canAccept={may("monitoring.ack")} />;
}
