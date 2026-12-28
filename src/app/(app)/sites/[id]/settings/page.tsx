import { RefreshCw } from "lucide-react";
import { db } from "@/core/db/client";
import { getSettings } from "@/core/settings/service";
import { refreshSiteDataAction } from "@/core/sites/actions";
import { openDeletion, previewDeletion } from "@/core/sites/deletion/service";
import { changedChecks } from "@/modules/monitoring/checks/changed";
import { getContactInfo } from "@/modules/monitoring/contact/service";
import { getSiteMonitoring } from "@/modules/monitoring/service";
import { ContactForm } from "@/modules/monitoring/ui/contact-form";
import { SiteChecksForm } from "@/modules/monitoring/ui/site-checks-form";
import type { WorklogSettings } from "@/modules/worklog/config";
import { getSiteReminders } from "@/modules/worklog/service";
import { SiteRemindersCard } from "@/modules/worklog/ui/reminders";
import { ActionButton } from "@/ui/form";
import { Card } from "@/ui/kit";
import { Question } from "@/ui/question";
import { siteFormOptions } from "../../form-options";
import { loadTab } from "../load";
import { DangerZone } from "./danger-zone";
import { SiteNameCard, SitePeopleCard } from "./site-forms";

export default async function SiteSettingsPage({ params }: PageProps<"/sites/[id]/settings">) {
  const { user, site, may } = await loadTab((await params).id, "monitoring.settings");
  // Without `monitoring.read` there is nothing to set.
  await loadTab(site.id);
  const [data, contact] = await Promise.all([getSiteMonitoring(user, site.id), getContactInfo(user, site.id)]);
  const [reminders, defaults] = await Promise.all([may("worklog.manage") ? getSiteReminders(user, site.id) : null, getSettings<WorklogSettings>(db, user.workspace.id, "worklog")]);
  const options = site.archivedAt ? null : await siteFormOptions(user, site);
  const changed = changedChecks(data.switches, data.config, data.defaults);
  const canDelete = !!site.archivedAt && user.isOwner && may("core.sites.delete");
  const deleting = canDelete ? await openDeletion(site.id) : null;
  const deletion = canDelete && !deleting ? await previewDeletion(user, site.id) : null;
  return (
    <div className="grid grid-cols-1 gap-4">
      <Question
        question="How we check this site" tone="neutral"
        answer={`Default settings${changed.length ? `, with ${changed.length} change${changed.length === 1 ? "" : "s"}` : ""}`}
        hint="Leave a number empty to use the default one."
      />
      {may("core.sites.write") && !site.archivedAt && <SiteNameCard key={site.name} siteId={site.id} name={site.name} title={site.discovery?.title ?? null} />}
      {options?.people && options.internal && <SitePeopleCard key={JSON.stringify(site.access)} siteId={site.id} access={site.access.map(({ userId, responsibilities }) => ({ userId, responsibilities }))} people={options.people} />}
      <SiteChecksForm siteId={site.id} data={data} changed={changed} />
      <ContactForm key={JSON.stringify([contact.values, contact.suggested])} siteId={site.id} values={contact.values} suggested={contact.suggested} />
      {may("core.sites.write") && !site.archivedAt && (
        <Card title="Site data" hint="The checks, the domain, DNS and hosting, SSL, the pages and the contact info. It comes by itself; use this when you don't want to wait." actions={<ActionButton action={refreshSiteDataAction.bind(null, site.id)}><RefreshCw /> Refresh site data</ActionButton>}>
          <p className="text-muted">What you wrote yourself stays, and nobody is alerted. What the discovery finds is on the Edit page.</p>
        </Card>
      )}
      {reminders && <SiteRemindersCard siteId={site.id} own={reminders} defaults={defaults} />}
      <DangerZone siteId={site.id} status={site.status} archived={!!site.archivedAt} canWrite={may("core.sites.write")} canArchive={may("core.sites.archive")} deleting={deleting} deletion={deletion} domain={site.domain} />
    </div>
  );
}
