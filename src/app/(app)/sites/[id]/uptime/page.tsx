import { acceptPageSizeAction } from "@/modules/monitoring/actions";
import { CHECKS } from "@/modules/monitoring/checks/meta";
import { slowest } from "@/modules/monitoring/dashboard";
import { getSiteMonitoring } from "@/modules/monitoring/service";
import { severityOf, toneOf } from "@/modules/monitoring/severity";
import { BarChart } from "@/ui/charts";
import { ActionButton } from "@/ui/form";
import { formatDate, formatSeconds, shortDuration } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Card, Numbers, Table, type Tone } from "@/ui/kit";
import { Timeline } from "@/ui/timeline";
import { UptimeBar, UptimeLegend } from "@/ui/uptime";
import { CircleCheck, CircleDashed, CircleX, ShieldAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import { loadSummary, loadTab } from "../load";

export default async function SiteUptimePage({ params }: PageProps<"/sites/[id]/uptime">) {
  const { user, site, tz, may, runs } = await loadTab((await params).id);
  const [data, summary] = await Promise.all([getSiteMonitoring(user, site.id), loadSummary(site.id)]);
  const load = summary!.load;
  const values = load.map((b) => b.value);
  const max = Math.max(...values.map((v) => v ?? 0));
  const measured = values.filter((v) => v !== null).length;
  return (
    <div className="grid grid-cols-1 gap-4">
      <Card title="Last 90 days" hint={summary!.online === null ? "One bar per day" : `One bar per day. Online ${summary!.online}% of the last 30 days`}>
        <div className="space-y-3">
          {/* Whole pixels per day, or the bars look uneven. */}
          <UptimeBar days={summary!.days} className="h-8 w-[269px] max-w-full md:w-[359px] lg:w-[449px] xl:w-[719px]" />
          <UptimeLegend />
        </div>
      </Card>
      <BarChart
        title="Load time" hint="Average of every 30 minutes, last 24 hours" category="speed" bars={load} format={formatSeconds} highlight={slowest(values)}
        empty={runs ? "Nothing was measured in the last 24 hours." : "Nothing was measured: the checks are off."}
        ticks={[0, 12, 24, 36, 48].map((at) => ({ at, label: at === 48 ? "Now" : load[at]!.label }))}
        alt={measured ? `Load time every 30 minutes in the last 24 hours. The slowest was ${formatSeconds(max)} at ${load[values.indexOf(max)]!.label}` : "No load times"}
      />
      <section aria-labelledby="checks" className="space-y-3">
        <div>
          <h2 id="checks" className="type-heading">Checks</h2>
          <p className="type-hint text-hint">{runs ? "Every 5 minutes. Red is critical, amber is a warning." : "Not running: the site is paused or archived. These are the last results."}</p>
        </div>
        <Table head={["Check", "Status", "Latest result", { label: "Answered in", className: "max-md:hidden" }, { label: "Last run", className: "max-sm:hidden" }]}>
          {data.checks.map((c) => {
            const off = !c.enabled || (c.key === "must_contain" && !data.config.must_contain.text);
            const [label, tone, icon]: [string, Tone, LucideIcon] = off
              ? ["Off", "off", CircleDashed]
              : c.status === "failing" ? (severityOf(c.key) === "critical" ? ["Failing", "bad", CircleX] : ["Warning", "warn", TriangleAlert])
              : c.result?.status === "blocked" ? ["Blocked", "warn", ShieldAlert]
              : c.status === "ok" ? ["OK", "ok", CircleCheck] : ["Not run yet", "off", CircleDashed];
            return (
              <tr key={c.key}>
                <td className="min-w-32"><p className="type-label">{CHECKS[c.key].label}</p><p className="type-hint text-hint max-lg:hidden">{CHECKS[c.key].hint}</p></td>
                <td><Badge tone={tone} icon={icon}>{label}</Badge></td>
                <td className="max-w-md break-words text-fg-2 first-letter:uppercase">
                  {(!off && c.result?.details && <Numbers>{c.result.details}</Numbers>) || "–"}
                  {c.key === "page_size" && c.status === "failing" && !off && may("monitoring.ack") && (
                    <div className="mt-2">
                      <ActionButton action={acceptPageSizeAction.bind(null, site.id)} confirm="Use the current size as the normal one? Do this after a change you made on purpose.">This size is normal now</ActionButton>
                    </div>
                  )}
                </td>
                <td className="num whitespace-nowrap max-md:hidden">{formatSeconds(c.result?.ms ?? null)}</td>
                <td className="whitespace-nowrap text-muted max-sm:hidden">{c.lastCheckedAt ? <RelativeTime date={c.lastCheckedAt} exact={formatDate(c.lastCheckedAt, tz)} /> : "–"}</td>
              </tr>
            );
          })}
        </Table>
      </section>
      <Card title="Incidents" hint="Each time something was wrong, the newest first">
        {data.incidents.length ? (
          <Timeline
            items={data.incidents.map((i) => ({
              id: i.id,
              // Like its card, which knows more: missing pages can be either.
              tone: i.resolvedAt ? "off" : (summary!.problems.find((p) => p.kind === i.kind)?.tone ?? toneOf(severityOf(i.kind))),
              title: `${i.check}: ${i.cause}`,
              time: <RelativeTime date={i.startedAt} exact={formatDate(i.startedAt, tz)} />,
              children: i.resolvedAt ? <Numbers>{`Lasted ${shortDuration(i.resolvedAt.getTime() - i.startedAt.getTime())}, until ${formatDate(i.resolvedAt, tz)}`}</Numbers> : "Still open",
            }))}
          />
        ) : <p className="flex items-center gap-2 text-muted"><CircleCheck size={16} aria-hidden className="text-ok" /> No incidents so far.</p>}
      </Card>
    </div>
  );
}
