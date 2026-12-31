"use client";

import { ArrowRight, CircleCheck, CirclePause, ExternalLink } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore, type ReactNode } from "react";
import { ackEventAction } from "@/core/events/actions";
import { runJobAction } from "@/core/jobs/actions";
import { Sheet } from "@/ui/dialog";
import { ActionButton } from "@/ui/form";
import { Details, LinkButton, textLink } from "@/ui/kit";
import { platformName } from "@/ui/platform";
import { SiteIcon } from "@/ui/site-icon";
import { DaysLeft, ProblemCard } from "@/ui/status";
import { UptimeBar, UptimeLegend } from "@/ui/uptime";
import { Company } from "./bought-at";
import { ProblemPages, WhoIsOnIt } from "./problems";
import { rowId, type Site } from "./sites-table";
import { isQuiet } from "../statuses";
import { SiteBadge } from "./status";

/** The site page shows more of them. */
const PAGES_HERE = 3;
const WIDE = "(min-width: 48rem)";
const subscribe = (tell: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", tell);
  return () => query.removeEventListener("change", tell);
};

/** Keys that mean something else where the focus is. */
const BUSY = "input, textarea, select, [role=menu], [role=listbox], [role=combobox], [role=alertdialog]";

/** One site next to the table, without leaving the page. On a phone it covers the screen. */
export function QuickView({ site, dates, onClose, onMove }: { site: Site | null; dates: string[]; onClose: () => void; onMove: (by: 1 | -1) => void }) {
  const wide = useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches, () => true);
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const by = ({ ArrowUp: -1, ArrowDown: 1 } as const)[e.key];
    if (!by || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || (e.target instanceof Element && e.target.closest(BUSY))) return;
    e.preventDefault();
    onMove(by);
  });
  const isOpen = site !== null;
  // It is gone by the time the panel closes.
  const last = useRef<string>(undefined);
  useEffect(() => {
    if (site) last.current = site.id;
  }, [site]);
  useEffect(() => {
    if (!isOpen) return;
    const listen = (e: KeyboardEvent) => onKey(e);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, [isOpen]);
  return (
    <Sheet
      side="end" modal={!wide} open={isOpen} onOpenChange={(open) => !open && onClose()}
      returnFocus={() => (last.current ? document.getElementById(rowId(last.current)) : null)}
      className="w-full max-w-full md:w-[26rem]"
      title={site && (
        <span className="flex items-start gap-3">
          <SiteIcon name={site.name} src={site.icon} size="lg" />
          <span className="min-w-0">
            <span className="block wrap-anywhere">{site.name}</span>
            <a href={site.url} target="_blank" rel="noreferrer" className={`type-label ${textLink} inline-flex items-center gap-1 wrap-anywhere`}>{site.domain} <ExternalLink size={12} aria-hidden className="shrink-0" /><span className="sr-only"> (opens the site)</span></a>
          </span>
        </span>
      )}
    >
      {site && <Content site={site} dates={dates} />}
    </Sheet>
  );
}

function Content({ site: s, dates }: { site: Site; dates: string[] }) {
  const check = s.canRun && <ActionButton action={runJobAction.bind(null, "monitoring.uptime", s.id)} done="Queued. The new result shows here in a moment.">Check now</ActionButton>;
  const until = (date: string | null, days: number | null): ReactNode => date && <span className="flex flex-wrap items-center gap-2"><span className="num">{date}</span> <DaysLeft days={days} /></span>;
  return (
    <div className="space-y-5">
      <SiteBadge {...s} />
      {s.problem ? (
        <div className="space-y-2">
          <ProblemCard tone={s.problem.tone} title={s.problem.title} footer={<><WhoIsOnIt problem={s.problem} ack={ackEventAction} /> {check}</>}>
            {s.problem.text}
            {s.problem.pages && <ProblemPages pages={s.problem.pages} first={PAGES_HERE} />}
          </ProblemCard>
          {s.problems > 1 && <p className="type-hint text-hint">And <span className="num">{s.problems - 1}</span> more, on the full page.</p>}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-muted">
          {isQuiet(s.status) ? <><CirclePause size={16} aria-hidden /> It isn&apos;t live, so its checks don&apos;t alert anyone.</> : s.status === "up" ? <><CircleCheck size={16} aria-hidden className="text-ok" /> No open problems.</> : "No open problems."}
        </p>
      )}
      <Details
        items={[
          ["Client", s.client],
          ...(s.team ? [["Team", s.team.map((t) => t.name).join(", ")] as [string, ReactNode]] : []),
          ["Hosting", s.hosting],
          ["Domain bought at", s.registrar && <Company key="r" name={s.registrar} url={s.registrarUrl} />],
          ["Domain expires", until(s.domainDate, s.domainDays)],
          ["SSL expires", until(s.sslDate, s.sslDays)],
          ["Platform", platformName(s)],
        ]}
      />
      {(s.links?.admin || s.links?.panel) && (
        <div className="flex flex-wrap gap-2">
          {s.links.admin && <LinkButton variant="secondary" href={s.links.admin} target="_blank" rel="noreferrer">wp-admin <ExternalLink /></LinkButton>}
          {s.links.panel && <LinkButton variant="secondary" href={s.links.panel} target="_blank" rel="noreferrer">Hosting panel <ExternalLink /></LinkButton>}
        </div>
      )}
      <div className="space-y-2">
        <p className="type-label text-muted">Last <span className="num">90</span> days</p>
        {/* Whole pixels for each day, or the bars look uneven. */}
        <UptimeBar key={s.id} days={s.days.map((d, i) => ({ date: dates[i]!, status: d }))} className="w-[269px] md:w-[359px]" />
        <UptimeLegend />
      </div>
      <LinkButton href={`/sites/${s.id}`} className="w-full">Open full page <ArrowRight className="rtl:rotate-180" /></LinkButton>
      <p className="type-hint text-hint max-md:hidden">↑ and ↓ show the next site, Esc closes this.</p>
    </div>
  );
}
