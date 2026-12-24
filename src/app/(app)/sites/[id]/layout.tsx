import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { runJobAction } from "@/core/jobs/actions";
import { can } from "@/core/permissions/can";
import type { getSiteSummary } from "@/modules/monitoring/site-summary";
import { BoughtAt } from "@/modules/monitoring/ui/bought-at";
import { SiteBadge } from "@/modules/monitoring/ui/status";
import { modules } from "@/registry";
import { cn } from "@/ui/cn";
import { Crumb } from "@/ui/crumbs";
import { ActionButton } from "@/ui/form";
import { formatSeconds } from "@/ui/format";
import { Badge, Numbers, textLink } from "@/ui/kit";
import { LiveRefresh } from "@/ui/live-refresh";
import { Tabs } from "@/ui/nav";
import { PlatformIcon } from "@/ui/platform";
import { DaysLeft, StatusBadge } from "@/ui/status";
import { loadSite, loadSummary } from "./load";
import { SiteMenu } from "./site-menu";

type Summary = NonNullable<Awaited<ReturnType<typeof getSiteSummary>>>;

export async function generateMetadata({ params }: LayoutProps<"/sites/[id]">): Promise<Metadata> {
  return { title: (await loadSite((await params).id)).site.name };
}

export default async function SiteLayout({ params, children }: LayoutProps<"/sites/[id]">) {
  const { id } = await params;
  const { user, site } = await loadSite(id);
  const summary = await loadSummary(id);
  const resource = { siteId: id };
  const run = site.status === "active" && !site.archivedAt && can(user, "core.jobs.run", resource);
  const tabs = modules
    .flatMap((m) => m.siteTabs)
    .filter((t) => can(user, t.permission, resource))
    .sort((a, b) => a.order - b.order)
    .map((t) => ({ label: t.label, href: `/sites/${id}/${t.key}` }));
  const badge = site.archivedAt ? <Badge tone="off">Archived</Badge> : summary ? <SiteBadge {...summary} /> : site.status === "paused" ? <StatusBadge status="paused" /> : <Badge>Active</Badge>;
  return (
    <>
      <Crumb href={`/sites/${id}`} name={site.name} />
      {tabs.map((t) => <Crumb key={t.href} href={t.href} name={t.label} />)}
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="type-title break-words">{site.name}</h1>
            {badge}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted">
            <a href={site.url} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1`}>{site.domain} <ExternalLink size={14} aria-hidden /><span className="sr-only"> (opens the site)</span></a>
            {site.client && (can(user, "core.clients.read") ? <Link href={`/clients/${site.client.id}`} className="underline-offset-4 hover:text-fg hover:underline">{site.client.name}</Link> : <span>{site.client.name}</span>)}
            <PlatformIcon platform={site.platform} hasWoocommerce={site.hasWoocommerce} />
            {summary && <LiveRefresh at={summary.at.toISOString()} seconds={15} />}
          </div>
          {summary && <BoughtAt {...summary.bought} />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SiteMenu
            siteId={id} status={site.status} archived={!!site.archivedAt} canRun={run}
            canWrite={can(user, "core.sites.write", resource)} canArchive={can(user, "core.sites.delete", resource)}
          />
          {run && <ActionButton variant="primary" action={runJobAction.bind(null, "monitoring.uptime", id)} done="Queued. The new result shows here in a moment.">Check now</ActionButton>}
        </div>
      </header>
      {summary && <Strip s={summary} woo={site.hasWoocommerce} />}
      {tabs.length > 0 && <Tabs items={[{ label: "Overview", href: `/sites/${id}` }, ...tabs]} />}
      {children}
    </>
  );
}

function Strip({ s, woo }: { s: Summary; woo: boolean }) {
  const count = (n: number | null) => (n === null ? "–" : n.toLocaleString("en"));
  const items: { label: string; hint: string; value: ReactNode; badge?: boolean }[] = [
    { label: "Status", hint: s.lastCheckedAt ? "From the last check" : "Waiting for the first check", value: <SiteBadge {...s} />, badge: true },
    { label: "Average load time", hint: "Last 24 hours", value: s.loadMs === null ? "–" : <>{formatSeconds(s.loadMs).split(" ")[0]}<span className="type-body"> sec</span></> },
    { label: "Online", hint: "Last 30 days", value: s.online === null ? "–" : `${s.online}%` },
    { label: "Domain", hint: "Until it expires", value: <DaysLeft days={s.domainDays} />, badge: true },
    { label: "SSL certificate", hint: "Until it expires", value: <DaysLeft days={s.sslDays} />, badge: true },
    { label: "Pages", hint: "In the sitemap", value: count(s.pages) },
    ...(woo ? [{ label: "Products", hint: "In the shop", value: count(s.products) }] : []),
    { label: "Open problems", hint: "Right now", value: count(s.problems.length) },
  ];
  const cells = items.length + (s.label ? 1 : 0);
  return (
    <dl className="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line sm:grid-cols-4 min-[1400px]:flex">
      {items.map((i, at) => (
        <div key={i.label} className={cn(
            "flex flex-col gap-1 bg-surface-1 p-4 min-[1400px]:flex-1 min-[1400px]:px-3",
            // The name of a problem needs two cells. The last one fills what is left of its row.
            at === 0 && s.label && "col-span-2",
            at === items.length - 1 && cn(cells % 2 && "max-sm:col-span-2", cells % 4 === 3 && "sm:col-span-2", cells % 4 === 1 && "sm:col-span-4"),
          )}>
          <dt className="type-label text-muted">{i.label}</dt>
          <dd className={cn("flex h-8 items-center whitespace-nowrap", !i.badge && "type-number")}><span className={i.badge ? "flex min-w-0" : undefined}>{i.value}</span></dd>
          <dd className="type-hint text-hint"><Numbers>{i.hint}</Numbers></dd>
        </div>
      ))}
    </dl>
  );
}
