"use client";

import { CircleCheck, CirclePause } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { FormState } from "@/core/actions";
import type { OpenProblem } from "@/modules/monitoring/open-problems";
import { cn } from "@/ui/cn";
import { ActionButton } from "@/ui/form";
import { RelativeTime } from "@/ui/health";
import { Badge, Button, Card, tones, textLink } from "@/ui/kit";
import { PageFindings } from "@/ui/page-findings";
import { ProblemCard } from "@/ui/status";

const FIRST = 4;

/** Who takes care of a problem, or the button to say that it is you. */
export const WhoIsOnIt = ({ problem: p, ack }: { problem: Pick<OpenProblem, "id" | "acked" | "ackedBy" | "canAck">; ack: (id: string) => Promise<FormState> }) =>
  p.canAck ? <ActionButton action={() => ack(p.id)} done="Noted. We stop reminding about it.">I&apos;m on it</ActionButton> : p.acked && <Badge>{p.ackedBy ? `${p.ackedBy} is on it` : "Someone is on it"}</Badge>;

/** The pages a problem is about, and the way to the rest of them. */
export function ProblemPages({ pages: { shown, total, href }, first = shown.length }: { pages: NonNullable<OpenProblem["pages"]>; first?: number }) {
  const list = shown.slice(0, first);
  return (
    <div className="mt-3 border-t border-line-strong pt-3">
      <PageFindings pages={list} />
      {total > list.length && <Link href={href} className={`${textLink} mt-2 inline-block`}>and <span className="num">{total - list.length}</span> more</Link>}
    </div>
  );
}

/** The ticket that was opened for a problem, by the id of the problem. */
type Tickets = Record<string, number>;
const TicketLink = ({ number }: { number?: number }) => number && <Link href={`/tickets/${number}`} className={textLink}>Ticket <span className="num">#{number}</span></Link>;

/** The open problems on the page of their site: what happened, since when, and who takes care of it. */
export function SiteProblems({ problems, tickets = {}, paused, ack }: { problems: OpenProblem[]; tickets?: Tickets; paused: boolean; ack: (id: string) => Promise<FormState> }) {
  if (!problems.length) {
    const Icon = paused ? CirclePause : CircleCheck;
    return <p className={cn("type-label flex items-center gap-2 rounded-card border px-4 py-3", tones[paused ? "off" : "ok"])}><Icon size={16} aria-hidden /> No open problems{paused && ". The checks are paused"}</p>;
  }
  return (
    <section aria-label="Open problems" className="grid gap-3">
      {problems.map((p) => (
        <ProblemCard
          key={p.id} tone={p.tone} title={p.title}
          footer={
            <>
              <p className="type-hint text-muted">{p.about ? "Warned" : "Started"} <RelativeTime date={p.since} exact={p.sinceText} />{!p.acked && " · Nobody is on it yet"}</p>
              <WhoIsOnIt problem={p} ack={ack} />
              <TicketLink number={tickets[p.id]} />
            </>
          }
        >
          {p.text}{p.change && <> <Link href={p.change} className={textLink}>See what changed</Link></>}
          {p.pages && <ProblemPages pages={p.pages} />}
        </ProblemCard>
      ))}
    </section>
  );
}

/** Worst first. Those somebody works on already go last. */
export function Problems({ problems, tickets = {}, opensSites = false, title, empty, ack }: {
  problems: OpenProblem[];
  tickets?: Tickets;
  opensSites?: boolean;
  title: string;
  /** When there are none. */
  empty: ReactNode;
  ack: (id: string) => Promise<FormState>;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? problems : problems.slice(0, FIRST);
  return (
    <Card
      title={title}
      hint={problems.length > 1 ? "The worst first" : undefined}
      actions={problems.length > FIRST && (
        <Button variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : `See all ${problems.length} problems`}</Button>
      )}
    >
      {problems.length ? (
        <div className={cn("grid gap-3", problems.length > 1 && "lg:grid-cols-2")}>
          {shown.map((p) => (
            <ProblemCard
              key={p.id}
              tone={p.tone}
              title={p.title}
              site={p.site && (opensSites ? <Link href={`/sites/${p.site.id}`} className="underline-offset-4 hover:underline">{p.site.name}</Link> : p.site.name)}
              action={<WhoIsOnIt problem={p} ack={ack} />}
            >
              {p.text}
              {p.change && opensSites && <> <Link href={p.change} className={textLink}>See what changed</Link></>}
              {p.pages && !p.change && <> <Link href={p.pages.href} className={textLink}>See the page{p.pages.total > 1 && "s"}</Link></>}
              {tickets[p.id] && <> <TicketLink number={tickets[p.id]} /></>}
            </ProblemCard>
          ))}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-muted"><CircleCheck size={16} aria-hidden className="text-ok" /> {empty}</p>
      )}
    </Card>
  );
}
