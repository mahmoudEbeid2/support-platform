import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import { runJobAction } from "@/core/jobs/actions";
import { lifecycleOf } from "@/core/sites/constants";
import { can } from "@/core/permissions/can";
import { ReallyDown } from "@/modules/monitoring/ui/really-down";
import { SiteBadge } from "@/modules/monitoring/ui/status";
import { LiveTickets } from "@/modules/tickets/ui/live-tickets";
import { OpenBadges } from "@/modules/tickets/ui/open-badges";
import { modules } from "@/registry";
import { AutoRefresh } from "@/ui/auto-refresh";
import { Crumb } from "@/ui/crumbs";
import { ActionButton } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { textLink } from "@/ui/kit";
import { LifecycleBadge } from "@/ui/lifecycle";
import { Tabs } from "@/ui/nav";
import { platformName } from "@/ui/platform";
import { SiteIcon } from "@/ui/site-icon";
import { loadOpenTickets } from "../../open-tickets";
import { loadSite, loadSummary } from "./load";
import { lookNowAction } from "./really-down";
import { SiteMenu } from "./site-menu";

export async function generateMetadata({ params }: LayoutProps<"/sites/[id]">): Promise<Metadata> {
  return { title: (await loadSite((await params).id)).site.name };
}

export default async function SiteLayout({ params, children }: LayoutProps<"/sites/[id]">) {
  const { id } = await params;
  const { user, site } = await loadSite(id);
  const summary = await loadSummary(id);
  const resource = { siteId: id };
  const open = (await loadOpenTickets())?.[id];
  const run = !site.archivedAt && can(user, "core.jobs.run", resource);
  const tabs = modules
    .flatMap((m) => m.siteTabs)
    .filter((t) => can(user, t.permission, resource))
    .sort((a, b) => a.order - b.order)
    .map((t) => ({ label: t.label, href: `/sites/${id}/${t.key}`, count: t.key === "tickets" ? open?.total : undefined }));
  // Of a site that isn't live, how it does is on its tabs.
  const live = lifecycleOf(site) === "live";
  return (
    <>
      <LiveTickets />
      <Crumb href={`/sites/${id}`} name={site.name} />
      {tabs.map((t) => <Crumb key={t.href} href={t.href} name={t.label} />)}
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <SiteIcon name={site.name} src={site.icon} size="lg" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="type-title break-words">{site.name}</h1>
              {live && summary && <SiteBadge {...summary} />}
              <LifecycleBadge site={site} />
              <OpenBadges siteId={id} open={open} />
            </div>
            {site.discovery?.title && site.discovery.title !== site.name && <p dir="auto" title={site.discovery.title} className="type-hint line-clamp-1 text-start text-hint">{site.discovery.title}</p>}
            <div className="flex flex-wrap items-center gap-x-2 text-muted">
              <a href={site.url} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1 wrap-anywhere`}>{site.domain} <ExternalLink size={14} aria-hidden className="shrink-0" /><span className="sr-only"> (opens the site)</span></a>
              <span>· {platformName(site)}</span>
              {summary && (
                <span>
                  <AutoRefresh seconds={15} />· {summary.lastCheckedAt ? <>checked <RelativeTime date={summary.lastCheckedAt} exact={formatDate(summary.lastCheckedAt, user.workspace.timezone)} /></> : "waiting for the first check"}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SiteMenu
            siteId={id} status={site.status} stage={site.stage} archived={!!site.archivedAt} canRun={run}
            canWrite={can(user, "core.sites.write", resource)} canArchive={can(user, "core.sites.archive", resource)}
          />
          {!site.archivedAt && can(user, "monitoring.reach", resource) && <ReallyDown siteId={id} look={lookNowAction.bind(null, id, null)} report={run ? runJobAction.bind(null, "monitoring.uptime", id) : undefined} />}
          {run && <ActionButton variant="primary" action={runJobAction.bind(null, "monitoring.uptime", id)} done="Queued. The new result shows here in a moment.">Check now</ActionButton>}
        </div>
      </header>
      {tabs.length > 0 && <Tabs items={[{ label: "Overview", href: `/sites/${id}` }, ...tabs]} />}
      {children}
    </>
  );
}
