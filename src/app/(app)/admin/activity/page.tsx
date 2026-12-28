import { ArrowRight, History, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { activityActors, listActivity } from "@/core/activity/service";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { can, type CurrentUser } from "@/core/permissions/can";
import { listSites } from "@/core/sites/service";
import { isUuid } from "@/core/validation";
import { eventName, formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Avatar, Empty, LinkButton, Numbers, PageHeader, textLink } from "@/ui/kit";
import { ActivityFilters } from "./activity-filters";
import { describeAction, describeData } from "./words";

export const metadata: Metadata = { title: "Activity" };

type Row = Awaited<ReturnType<typeof listActivity>>["rows"][number];

/** Where the target lives, if it still exists and this person may open it. */
function targetHref(user: CurrentUser, r: Row) {
  if (/\.(archive|delete)$/.test(r.action) && r.targetType !== "site") return null;
  if (r.action === "site.delete") return null;
  if (r.targetType === "user" || r.targetType === "invitation") return r.targetName && can(user, "core.users.manage") ? `/admin/users?${new URLSearchParams({ q: r.targetName })}` : null;
  if (r.targetType === "event") return typeof r.data?.siteId === "string" && can(user, "core.sites.read") ? `/sites/${r.data.siteId}` : null;
  if (!r.targetId) return null;
  const id = encodeURIComponent(r.targetId);
  switch (r.targetType) {
    case "site": return can(user, "core.sites.read") ? `/sites/${id}` : null;
    case "client": return can(user, "core.clients.read") ? `/clients/${id}` : null;
    case "renewal": return can(user, "monitoring.renewals.manage") ? `/renewals/${id}` : null;
    case "ticket": return can(user, "tickets.read") ? `/tickets/${id}` : null;
    case "worklog": return typeof r.data?.siteId === "string" && can(user, "worklog.read") ? `/sites/${r.data.siteId}/work-log` : null;
    case "role": return can(user, "core.roles.manage") ? `/admin/roles/${id}` : null;
    case "team": return can(user, "teams.manage") ? "/admin/settings/teams" : null;
    case "job": return can(user, "core.jobs.read") ? `/admin/jobs/${id}` : null;
    case "settings": return can(user, "settings.email") ? "/admin/settings/email" : null;
    case "module": return can(user, "core.settings.manage") ? "/admin/settings" : null;
    default: return null;
  }
}

export default async function ActivityPage({ searchParams }: PageProps<"/admin/activity">) {
  const user = await requirePage("core.activity.read");
  const { timezone } = user.workspace;
  const params = await searchParams;
  const get = (k: string) => (typeof params[k] === "string" ? params[k].trim().slice(0, 100) : "");
  const f = { user: isUuid(get("user")) ? get("user") : "", action: get("action"), target: get("target") };
  const [{ rows, hasMore, page }, actors, clients, sites] = await Promise.all([
    listActivity(user, { userId: f.user || undefined, action: f.action, target: f.target, page: Math.min(10_000, Math.trunc(Number(get("page"))) || 1) }),
    activityActors(user),
    can(user, "core.clients.read") ? listClients(user) : [],
    can(user, "core.sites.read") ? listSites(user) : [],
  ]);
  const names = Object.fromEntries([...actors.map((a) => [a.id, a.email]), ...clients.map((c) => [c.id, c.name]), ...sites.map((s) => [s.id, s.domain])]) as Record<string, string>;
  const filtered = Object.values(f).some(Boolean);
  const link = (p: number) => `/admin/activity?${new URLSearchParams({ ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), page: String(p) })}`;
  return (
    <>
      <PageHeader title="Activity" sub="Who changed what, the newest first." />
      <div className="space-y-4">
        <ActivityFilters key={`${f.user}|${f.action}`} values={{ q: f.target, user: f.user, action: f.action }} people={actors.map((a) => ({ value: a.id, label: a.email }))} />
        {rows.length ? (
          <ol className="divide-y divide-line rounded-card border border-line bg-surface-1">
            {rows.map((r) => {
              const { text, showsTarget, after } = describeAction(r.action);
              const target = showsTarget ? (r.targetType === "event" && r.targetName ? eventName(r.targetName) : (r.targetName ?? r.targetType)) : null;
              const href = target && targetHref(user, r);
              const details = r.action === "auth.login" ? [] : describeData(r.data, names);
              const how = r.action === "auth.login" && ({ password: "with a password", app: "with a password or link, and a code", backup: "with a backup code" }[String(r.data?.method)] ?? "with an email link");
              return (
                <li key={r.id} className="flex items-start gap-3 p-4">
                  <Avatar name={r.actorLabel} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <p className="min-w-0 wrap-anywhere text-fg-2">
                        <span className="type-label text-fg">{r.actorLabel}</span> {text} {how}{target && (href ? <Link href={href} className={textLink}>{target}</Link> : <span className="text-fg">{target}</span>)}{after && ` ${after}`}
                      </p>
                      <div className="type-hint text-hint">
                        <RelativeTime date={r.createdAt} exact={formatDate(r.createdAt, timezone)} />
                        {r.ip && <span className="max-sm:hidden"> from <span className="num">{r.ip}</span></span>}
                      </div>
                    </div>
                    {details.length > 0 && (
                      <details className="mt-1 text-muted">
                        <summary className="type-label w-fit rounded-control">{details.some((d) => d.from !== undefined) ? "What changed" : "Details"}</summary>
                        <dl className="mt-2 max-h-80 space-y-2 overflow-y-auto">
                          {details.map((d) => (
                            <div key={d.label} className="wrap-anywhere">
                              <dt className="type-hint text-hint">{d.label}</dt>
                              <dd className="text-fg-2">
                                {d.from !== undefined && <><span className="text-muted"><Numbers>{d.from}</Numbers></span> <ArrowRight size={12} role="img" aria-label="changed to" className="mx-1 inline text-hint rtl:rotate-180" /> </>}
                                <Numbers>{d.to}</Numbers>
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : filtered
          ? <Empty icon={Search} action={<LinkButton href="/admin/activity" variant="secondary">Clear the filters</LinkButton>}>Nothing matches these filters.</Empty>
          : <Empty icon={History}>Nothing has happened yet.</Empty>}
        {(page > 1 || hasMore) && (
          <nav aria-label="Pages" className="flex flex-wrap gap-2">
            {page > 1 && <LinkButton variant="secondary" href={link(page - 1)}>Newer</LinkButton>}
            {hasMore && <LinkButton variant="secondary" href={link(page + 1)}>Older</LinkButton>}
          </nav>
        )}
      </div>
    </>
  );
}
