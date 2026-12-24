import { History } from "lucide-react";
import Link from "next/link";
import { ackEventAction } from "@/core/events/actions";
import { listSiteEvents } from "@/core/events/inbox";
import { can } from "@/core/permissions/can";
import { siteEventText } from "@/modules/monitoring/problem-text";
import { Problems } from "@/modules/monitoring/ui/problems";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Avatar, Badge, Card, Details, Empty, Notice, textLink } from "@/ui/kit";
import { platformName } from "@/ui/platform";
import { Timeline } from "@/ui/timeline";
import { loadSite, loadSummary } from "./load";

export default async function SitePage({ params }: PageProps<"/sites/[id]">) {
  const { user, site } = await loadSite((await params).id);
  const [summary, events] = await Promise.all([
    loadSummary(site.id),
    // A reminder says again what is on the list already.
    listSiteEvents(user, site, { except: ["monitoring.reminder"] }),
  ]);
  const tz = user.workspace.timezone;
  const d = site.discovery;
  const link = (url: string) => <a href={url} target="_blank" rel="noreferrer" className={`${textLink} break-all`}>{url}</a>;
  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="grid min-w-0 gap-4">
        {summary && <Problems onSite opensSites title="Open problems" empty={summary.status === "paused" ? "None. The checks are paused." : "None. Everything we check is fine."} problems={summary.problems} ack={ackEventAction} />}
        {summary && (
          events.length ? (
            <Card title="Latest events" hint="What our checks noticed, the newest first">
              <Timeline items={events.map((e) => {
                const plain = siteEventText(e);
                return { id: e.id, tone: e.tone, title: plain?.title ?? e.title, time: <RelativeTime date={e.at} exact={formatDate(e.at, tz)} />, children: plain?.text ?? e.lines[0] };
              })} />
            </Card>
          ) : <Empty icon={History}>Nothing has happened yet. Problems and changes will show here.</Empty>
        )}
        {site.internal && site.notes && (
          <Card title="Internal notes" hint="Clients don't see these"><p className="break-words whitespace-pre-wrap text-fg-2">{site.notes}</p></Card>
        )}
      </div>
      <div className="grid min-w-0 gap-4 md:max-xl:grid-cols-2">
        <Card title="Details">
          <Details
            items={[
              ["Address", link(site.url)],
              ["Client", site.client && (can(user, "core.clients.read") ? <Link href={`/clients/${site.client.id}`} className={textLink}>{site.client.name}</Link> : site.client.name)],
              ["Platform", platformName(site)],
              ["Sitemap", site.sitemapUrl && link(site.sitemapUrl)],
              ...(site.finalHost && site.finalHost !== new URL(site.url).hostname ? [["Opens at", site.finalHost] as [string, string]] : []),
              ...(site.internal && site.externalId ? [["External ID", site.externalId] as [string, string]] : []),
              ["Added", formatDate(site.createdAt, tz, false)],
              ["Last discovery", d ? <RelativeTime key="d" date={d.at} exact={formatDate(d.at, tz)} /> : "Not run yet"],
              // Without the monitoring this is all we know about the dates.
              ...(!summary && d ? [["Domain expires", formatDate(d.domainExpiresAt, tz, false)], ["SSL expires", formatDate(d.sslValidTo, tz, false)]] as [string, string][] : []),
            ]}
          />
          {d && d.warnings.length > 0 && <div className="mt-4 space-y-2">{d.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}</div>}
        </Card>
        {site.internal && (
          <Card title="Team">
            {site.access.length ? (
              <ul className="space-y-2">
                {site.access.map((a) => <li key={a.userId} className="flex items-center gap-2"><Avatar name={a.name || a.email} /> <span className="min-w-0 truncate">{a.name || a.email}</span>{a.responsibility && <Badge>{a.responsibility}</Badge>}</li>)}
              </ul>
            ) : <p className="text-muted">Nobody is assigned. Choose people under More, Edit details.</p>}
          </Card>
        )}
        {site.internal && site.links.length > 0 && (
          <Card title="Links">
            <ul className="space-y-2">
              {site.links.map((l) => (
                <li key={l.id} className="flex items-center gap-2">
                  {l.color && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: l.color }} />}
                  <a href={l.url} target="_blank" rel="noreferrer" className={`${textLink} min-w-0 truncate`}>{l.label || l.url}</a>
                  <Badge>{l.type.replace("_", " ")}</Badge>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </div>
  );
}
