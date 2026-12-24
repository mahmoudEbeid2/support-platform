import { NotebookPen, Plus } from "lucide-react";
import Link from "next/link";
import { WORK_LABELS, WORK_TYPES } from "@/modules/worklog/constants";
import { getWorkSummary, listWork } from "@/modules/worklog/service";
import { WorkDialog } from "@/modules/worklog/ui/work-dialog";
import { WorkCards, WorkTimeline } from "@/modules/worklog/ui/work-list";
import { lastWorkedOn } from "@/modules/worklog/words";
import { chipStyle } from "@/ui/chip";
import { Button, Card, Empty, LinkButton } from "@/ui/kit";
import { Question } from "@/ui/question";
import { loadTab } from "../load";
import { ExportWork } from "./export-work";

const PAGE = 50;

export default async function WorkLogPage({ params, searchParams }: PageProps<"/sites/[id]/work-log">) {
  const { user, site, may } = await loadTab((await params).id, "worklog.read");
  const query = await searchParams;
  const type = WORK_TYPES.find((t) => t === query.type);
  const limit = Math.max(PAGE, Math.trunc(Number(query.n)) || PAGE);
  // One more than fits, to know if there is more.
  const [summary, found] = await Promise.all([getWorkSummary(user, site.id), listWork(user, site.id, { type, limit: limit + 1 })]);
  const entries = found.slice(0, limit);
  const path = `/sites/${site.id}/work-log`;
  const href = (t?: string, n?: number) => {
    const q = new URLSearchParams({ ...(t && { type: t }), ...(n && { n: String(n) }) }).toString();
    return q ? `${path}?${q}` : path;
  };
  const add = may("worklog.write") && <WorkDialog siteId={site.id} today={summary.today} trigger={<Button><Plus /> Log work</Button>} />;
  return (
    <div className="grid grid-cols-1 gap-4">
      <Question question="When was this site last worked on?" answer={lastWorkedOn(summary.last, summary.today)} tone={summary.last.some((l) => l.old) ? "warn" : summary.last.length ? "neutral" : "off"}>
        {summary.last.length > 0 && <ExportWork siteId={site.id} today={summary.today} />}
        {add}
      </Question>
      <WorkCards summary={summary} />
      {summary.last.length > 0 && (
        <nav aria-label="Kind of work" className="flex flex-wrap gap-2">
          {[undefined, ...WORK_TYPES].map((t) => <Link key={t ?? "all"} href={href(t)} aria-current={t === type ? "page" : undefined} scroll={false} className={chipStyle(t === type)}>{t ? WORK_LABELS[t] : "All"}</Link>)}
        </nav>
      )}
      {entries.length
        ? <Card><WorkTimeline entries={entries} today={summary.today} linkTickets={may("tickets.read")} /></Card>
        : <Empty icon={NotebookPen}>{type ? `No ${type === "seo" ? "SEO" : type} work is logged yet.` : "Nothing is logged yet. Finished tickets show here by themselves."}</Empty>}
      {found.length > limit && <LinkButton variant="secondary" href={href(type, limit + PAGE)} scroll={false} className="justify-self-center">Show more</LinkButton>}
    </div>
  );
}
