import { forbidden } from "next/navigation";
import { listOpenEvents } from "@/core/events/inbox";
import { runJobAction } from "@/core/jobs/actions";
import { can } from "@/core/permissions/can";
import { acceptPageSizeAction } from "@/modules/monitoring/actions";
import { CHECKS } from "@/modules/monitoring/checks/meta";
import { duration } from "@/modules/monitoring/duration";
import { getSiteMonitoring } from "@/modules/monitoring/service";
import { getSiteRenewals } from "@/modules/monitoring/renewals";
import { getSiteProviders } from "@/modules/monitoring/providers/service";
import { getSiteContent } from "@/modules/monitoring/content";
import { OpenEvents } from "@/modules/monitoring/ui/open-events";
import { SiteChecksForm } from "@/modules/monitoring/ui/site-checks-form";
import { SiteContent } from "@/modules/monitoring/ui/site-content";
import { SiteProviders } from "@/modules/monitoring/ui/site-providers";
import { SiteRenewals } from "@/modules/monitoring/ui/site-renewals";
import { StatusBadge } from "@/modules/monitoring/ui/status";
import { AutoRefresh } from "@/ui/auto-refresh";
import { ActionButton } from "@/ui/form";
import { formatDate, formatDuration } from "@/ui/format";
import { Badge, Card, Details, Table, type Tone } from "@/ui/kit";
import { loadSite } from "../load";

export default async function SiteMonitoringPage({ params }: PageProps<"/sites/[id]/monitoring">) {
  const { user, site } = await loadSite((await params).id);
  const resource = { siteId: site.id };
  if (!can(user, "monitoring.read", resource)) forbidden();
  const [data, events, renewals, content, providers] = await Promise.all([
    getSiteMonitoring(user, site.id),
    listOpenEvents(user, "monitoring", site.id),
    getSiteRenewals(user, site.id),
    getSiteContent(user, site.id),
    getSiteProviders(user, site.id),
  ]);
  const { state, status, checks, incidents } = data;
  const tz = user.workspace.timezone;
  const runs = site.status === "active" && !site.archivedAt;
  const run = runs && can(user, "core.jobs.run", resource);
  return (
    <>
      <AutoRefresh seconds={15} />
      <OpenEvents events={events} />
      <div className="space-y-5">
        <Card
          title={<StatusBadge status={status} />}
          actions={run && (
            <div className="flex flex-wrap items-start gap-2">
              <ActionButton action={runJobAction.bind(null, "monitoring.hourly", site.id)} showOk>Run hourly checks</ActionButton>
              <ActionButton action={runJobAction.bind(null, "monitoring.uptime", site.id)} showOk>Check now</ActionButton>
            </div>
          )}
        >
          {state ? (
            <Details
              items={[
                ["Last check", formatDate(state.lastCheckedAt, tz)],
                ...(state.downSince ? [["Down since", formatDate(state.downSince, tz)] as [string, string]] : []),
                ["Last answer", state.lastHttpStatus ? `HTTP ${state.lastHttpStatus}` : null],
                ["Response time", formatDuration(state.lastMs)],
                ...(state.lastError ? [["Problem", state.lastError] as [string, string]] : []),
              ]}
            />
          ) : (
            <p className="text-muted">{runs ? "Not checked yet. The first check runs within 5 minutes." : "Not checked: the site is paused or archived."}</p>
          )}
        </Card>
        <Table head={["Check", "Status", "Latest result", "Response", "Last run"]}>
          {checks.map((c) => {
            const off = !c.enabled || (c.key === "must_contain" && !data.config.must_contain.text);
            const blocked = c.result?.status === "blocked" && c.status !== "failing";
            const [label, tone]: [string, Tone] = off
              ? ["off", "neutral"]
              : c.status === "failing" ? ["failing", CHECKS[c.key].down ? "bad" : "warn"]
              : blocked ? ["blocked", "warn"]
              : c.status === "ok" ? ["ok", "good"] : ["not run yet", "neutral"];
            return (
              <tr key={c.key}>
                <td className="whitespace-nowrap">{CHECKS[c.key].label}</td>
                <td><Badge tone={tone}>{label}</Badge></td>
                <td className="max-w-md break-words">
                  {(!off && c.result?.details) || "–"}
                  {c.key === "page_size" && c.status === "failing" && !off && can(user, "monitoring.ack", resource) && (
                    <div className="mt-2">
                      <ActionButton action={acceptPageSizeAction.bind(null, site.id)} confirm="Use the current size as the normal one? Do this after a change you made on purpose." showOk>
                        This size is normal now
                      </ActionButton>
                    </div>
                  )}
                </td>
                <td className="whitespace-nowrap">{formatDuration(c.result?.ms ?? null)}</td>
                <td className="whitespace-nowrap">{formatDate(c.lastCheckedAt, tz)}</td>
              </tr>
            );
          })}
        </Table>
        <SiteContent siteId={site.id} data={content} timezone={tz} canAccept={can(user, "monitoring.ack", resource)} />
        <SiteProviders siteId={site.id} data={providers} timezone={tz} canManage={can(user, "monitoring.renewals.manage", resource)} />
        <SiteRenewals
          siteId={site.id}
          data={renewals}
          timezone={tz}
          can={{ manage: can(user, "monitoring.renewals.manage", resource), run, accept: can(user, "monitoring.ack", resource) }}
        />
        <Card title="Incidents">
          {incidents.length ? (
            <ol className="ml-1.5 border-l border-line">
              {incidents.map((i) => (
                <li key={i.id} className="relative pb-5 pl-5 last:pb-0">
                  <span aria-hidden className={`absolute top-1.5 -left-[5px] size-2.5 rounded-full ${i.resolvedAt ? "bg-muted" : "bg-danger"}`} />
                  <p className="font-medium break-words">{i.check}: {i.cause}</p>
                  <p className="text-xs text-muted">
                    {formatDate(i.startedAt, tz)}
                    {i.resolvedAt
                      ? ` to ${formatDate(i.resolvedAt, tz)}, lasted ${duration(i.resolvedAt.getTime() - i.startedAt.getTime())}`
                      : ", still open"}
                  </p>
                </li>
              ))}
            </ol>
          ) : <p className="text-muted">No incidents so far.</p>}
        </Card>
        {can(user, "monitoring.settings", resource) && <SiteChecksForm siteId={site.id} data={data} />}
      </div>
    </>
  );
}
