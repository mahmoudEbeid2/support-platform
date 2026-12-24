import { changedChecks } from "@/modules/monitoring/checks/changed";
import { getSiteMonitoring } from "@/modules/monitoring/service";
import { SiteChecksForm } from "@/modules/monitoring/ui/site-checks-form";
import { Question } from "@/ui/question";
import { loadTab } from "../load";
import { DangerZone } from "./danger-zone";

export default async function SiteSettingsPage({ params }: PageProps<"/sites/[id]/settings">) {
  const { user, site, may } = await loadTab((await params).id, "monitoring.settings");
  // Without `monitoring.read` there is nothing to set.
  await loadTab(site.id);
  const data = await getSiteMonitoring(user, site.id);
  const changed = changedChecks(data.switches, data.config, data.defaults);
  return (
    <div className="grid grid-cols-1 gap-4">
      <Question
        question="How we check this site" tone="neutral"
        answer={`Default settings${changed.length ? `, with ${changed.length} change${changed.length === 1 ? "" : "s"}` : ""}`}
        hint="Leave a number empty to use the default one."
      />
      <SiteChecksForm siteId={site.id} data={data} changed={changed} />
      <DangerZone siteId={site.id} status={site.status} archived={!!site.archivedAt} canWrite={may("core.sites.write")} canArchive={may("core.sites.delete")} />
    </div>
  );
}
