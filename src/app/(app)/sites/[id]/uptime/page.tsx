import { CircleCheck, CircleDashed, CircleX, ShieldAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import { acceptPageSizeAction, markFalseAlarmAction, undoFalseAlarmAction } from "@/modules/monitoring/actions";
import { onlineAnswer } from "@/modules/monitoring/answers";
import type { CheckKey } from "@/modules/monitoring/checks/meta";
import { getLoadTimes } from "@/modules/monitoring/load-times";
import { sentence } from "@/modules/monitoring/problem-text";
import { DAY, HISTORY_DAYS } from "@/modules/monitoring/queries";
import { getSiteMonitoring } from "@/modules/monitoring/service";
import { severityOf, toneOf } from "@/modules/monitoring/severity";
import { FalseAlarm } from "@/modules/monitoring/ui/false-alarm";
import { LoadChart } from "@/modules/monitoring/ui/load-chart";
import { ActionButton } from "@/ui/form";
import { formatDate, formatSeconds, shortDuration } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Card, Numbers, textLink, type Tone } from "@/ui/kit";
import { Question } from "@/ui/question";
import { Timeline } from "@/ui/timeline";
import { UptimeBar, UptimeLegend } from "@/ui/uptime";
import { loadSummary, loadTab } from "../load";
import { SiteWhere } from "../where";

/** Each check as what is true while it is OK, the most important first. */
const CHECKS: [CheckKey, string][] = [
  ["http", "Site answers"], ["dns", "Domain resolves"], ["wp_error", "No WordPress error"], ["redirect", "Stays on its domain"],
  ["must_contain", "Required text is there"], ["slow", "Not slow"], ["page_size", "Page has its normal size"],
];
/** Incidents that are on the page before "Show the older ones". */
const FIRST = 8;

export default async function SiteUptimePage({ params }: PageProps<"/sites/[id]/uptime">) {
  const { user, site, tz, may, runs } = await loadTab((await params).id);
  const [data, load, summary] = await Promise.all([getSiteMonitoring(user, site.id), getLoadTimes(user, site.id), loadSummary(site.id)]);
  const s = summary!;
  const online = onlineAnswer(s);
  const incidents = data.incidents.filter((i) => !i.resolvedAt || i.resolvedAt.getTime() > s.at.getTime() - HISTORY_DAYS * DAY);
  const alarms = incidents.filter((i) => i.falseAlarm).length;
  const timeline = (list: typeof incidents) => (
    <Timeline
      items={list.map((i) => {
        // Like its card, which knows more: missing pages can be either.
        const tone = i.resolvedAt ? "off" : (s.problems.find((p) => p.kind === i.kind)?.tone ?? toneOf(severityOf(i.kind)));
        return {
          id: i.id,
          tone,
          title: sentence(i.cause).replace(/\.$/, "") || i.check,
          time: <span className="num">{formatDate(i.startedAt, tz)}</span>,
          children: i.resolvedAt ? (
            <>
              <Numbers>{`Lasted ${shortDuration(i.resolvedAt.getTime() - i.startedAt.getTime())}`}</Numbers>
              {i.falseAlarm && <FalseAlarm by={i.falseAlarm.by} />}
              {may("monitoring.ack") && (
                <div>
                  {i.falseAlarm ? (
                    <ActionButton variant="ghost" className="-ms-3" title="Undo the false alarm?" action={undoFalseAlarmAction.bind(null, i.id)} confirm="It will count in the online percent and in the 90 days again. The history shows that you did it.">Undo false alarm</ActionButton>
                  ) : <ActionButton variant="ghost" className="-ms-3" title="Was this a false alarm?" action={markFalseAlarmAction.bind(null, i.id)} confirm="It won't count in the online percent or in the 90 days any more. It stays in the history with your name, and you can undo it.">Mark as false alarm</ActionButton>}
                </div>
              )}
            </>
          ) : <Badge tone={tone}>Ongoing</Badge>,
        };
      })}
    />
  );
  return (
    <div className="grid grid-cols-1 gap-4">
      <Question question="Is it online?" answer={online.text + (s.online === null ? "" : ` · ${s.online}% online in the last 30 days`)} tone={online.tone} />
      <LoadChart data={load} runs={runs} />
      <Card title="Checks right now" hint={runs ? "Every 5 minutes. Red is critical, amber is a warning" : "Not running: the site is archived. These are the last results"}>
        <ul className="divide-y divide-line">
          {CHECKS.map(([key, name]) => {
            const c = data.checks.find((x) => x.key === key)!;
            const off = !c.enabled || (key === "must_contain" && !data.config.must_contain.text);
            const [label, tone, icon]: [string, Tone, LucideIcon] = off
              ? ["Off", "off", CircleDashed]
              : c.status === "failing" ? (severityOf(key) === "critical" ? ["Failing", "bad", CircleX] : ["Warning", "warn", TriangleAlert])
              : c.result?.status === "blocked" ? ["Blocked", "warn", ShieldAlert]
              : c.status === "ok" ? ["OK", "ok", CircleCheck] : ["Not run yet", "off", CircleDashed];
            const detail = off ? (key === "must_contain" && c.enabled ? "No text is set for this site" : "Turned off for this site") : c.result?.details;
            return (
              <li key={key} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                <span className="w-24 shrink-0"><Badge tone={tone} icon={icon}>{label}</Badge></span>
                <div className="min-w-0 flex-1">
                  <p className="type-label">{name}</p>
                  {detail && <p className="type-hint break-words text-muted first-letter:uppercase"><Numbers>{detail}</Numbers></p>}
                </div>
                {key === "page_size" && c.status === "failing" && !off && may("monitoring.ack") && (
                  <ActionButton action={acceptPageSizeAction.bind(null, site.id)} confirm="Use the current size as the normal one? Do this after a change you made on purpose.">This size is normal now</ActionButton>
                )}
                {!off && c.lastCheckedAt && (
                  <p className="type-hint text-hint max-sm:hidden">
                    {c.result?.ms != null && <><span className="num">{formatSeconds(c.result.ms)}</span> · </>}<RelativeTime date={c.lastCheckedAt} exact={formatDate(c.lastCheckedAt, tz)} />
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </Card>
      <SiteWhere user={user} site={site} />
      <Card title="Last 90 days" hint={<Numbers>{`${s.incidents} incident${s.incidents === 1 ? "" : "s"} · ${s.downMs ? `${shortDuration(s.downMs)} down in total` : "never down"}${alarms ? ` · ${alarms} false alarm${alarms === 1 ? "" : "s"}, not counted` : ""}`}</Numbers>}>
        <div className="space-y-4">
          {/* Whole pixels per day, or the bars look uneven. */}
          <UptimeBar days={s.days} className="h-8 w-[269px] max-w-full md:w-[359px] lg:w-[449px] xl:w-[719px]" />
          <UptimeLegend />
          <div className="border-t border-line pt-4">
            {incidents.length ? (
              <>
                {timeline(incidents.slice(0, FIRST))}
                {incidents.length > FIRST && (
                  <details className="mt-4">
                    <summary className={`${textLink} w-fit rounded-control`}>Show the older ones (<span className="num">{incidents.length - FIRST}</span>)</summary>
                    <div className="mt-4">{timeline(incidents.slice(FIRST))}</div>
                  </details>
                )}
              </>
            ) : <p className="flex items-center gap-2 text-muted"><CircleCheck size={16} aria-hidden className="text-ok" /> No incidents.</p>}
          </div>
        </div>
      </Card>
    </div>
  );
}
