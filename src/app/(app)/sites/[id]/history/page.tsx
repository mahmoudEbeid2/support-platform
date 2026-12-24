import { History } from "lucide-react";
import Link from "next/link";
import { getSiteHistory, HISTORY_SHOWS, type HistoryShow } from "@/modules/monitoring/site-history";
import { FalseAlarm } from "@/modules/monitoring/ui/false-alarm";
import { chipStyle } from "@/ui/chip";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Card, Empty, LinkButton, Numbers } from "@/ui/kit";
import { Question } from "@/ui/question";
import { Timeline } from "@/ui/timeline";
import { loadTab } from "../load";
import { actionSentence } from "./sentence";

const PAGE = 30;
const MOST = 600;
const LABELS: Record<HistoryShow, string> = { problems: "Problems", team: "Changes by the team", renewals: "Renewals", tickets: "Tickets", work: "Work log" };
const EMPTY: Record<HistoryShow | "all", string> = {
  all: "Nothing has happened yet. Problems, changes and renewals will show here.", problems: "No problems so far.",
  team: "Nobody has changed anything on this site yet.", renewals: "Nothing was renewed yet, and no date was changed.",
  tickets: "No ticket was opened for this site yet.", work: "No work is logged for this site yet.",
};

export default async function SiteHistoryPage({ params, searchParams }: PageProps<"/sites/[id]/history">) {
  const { user, site, tz } = await loadTab((await params).id);
  const query = await searchParams;
  const show = HISTORY_SHOWS.find((s) => s === query.show) ?? null;
  const limit = Math.min(MOST, Math.max(PAGE, Math.trunc(Number(query.n)) || PAGE));
  const { entries, more, shows } = await getSiteHistory(user, site, { show, limit });
  const href = (s: HistoryShow | null, n?: number) => {
    const q = new URLSearchParams({ ...(s && { show: s }), ...(n && { n: String(n) }) }).toString();
    return `/sites/${site.id}/history${q && `?${q}`}`;
  };
  const latest = entries[0];
  return (
    <div className="grid grid-cols-1 gap-4">
      <Question
        question="What happened on this site?" tone={latest ? "neutral" : "off"}
        answer={latest ? (latest.by === "person" ? actionSentence(latest).title : latest.title) : show ? "Nothing of this kind yet" : "Nothing yet"}
        hint={latest && <>The latest, <RelativeTime date={latest.at} exact={formatDate(latest.at, tz)} /></>}
      />
      <nav aria-label="What to show" className="flex flex-wrap gap-2">
        {[null, ...shows].map((s) => (
          <Link key={s ?? "all"} href={href(s)} aria-current={s === show ? "page" : undefined} scroll={false} className={chipStyle(s === show)}>{s ? LABELS[s] : "All"}</Link>
        ))}
      </nav>
      {entries.length ? (
        <Card>
          <Timeline
            items={entries.map((e) => {
              const time = <RelativeTime date={e.at} exact={formatDate(e.at, tz)} />;
              if (e.by === "checks") return { id: e.id, tone: e.tone, title: e.title, time, children: (e.text || e.falseAlarm) && <><Numbers>{e.text ?? ""}</Numbers>{e.falseAlarm && <FalseAlarm by={e.falseAlarm.by} />}</> };
              const { title, hint } = actionSentence(e);
              return { id: e.id, tone: e.action === "renewal.renew" ? "ok" : "team", title, time, children: hint && <Numbers>{hint}</Numbers> };
            })}
          />
        </Card>
      ) : <Empty icon={History}>{EMPTY[show ?? "all"]}</Empty>}
      {more && limit < MOST && <LinkButton variant="secondary" href={href(show, limit + PAGE)} scroll={false} className="justify-self-center">Show more</LinkButton>}
    </div>
  );
}
