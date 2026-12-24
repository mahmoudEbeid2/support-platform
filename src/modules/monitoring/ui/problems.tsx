"use client";

import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { FormState } from "@/core/actions";
import type { OpenProblem } from "@/modules/monitoring/open-problems";
import { cn } from "@/ui/cn";
import { ActionButton } from "@/ui/form";
import { Badge, Button, Card, textLink } from "@/ui/kit";
import { ProblemCard } from "@/ui/status";

const FIRST = 4;

/** Who takes care of a problem, or the button to say that it is you. */
export const WhoIsOnIt = ({ problem: p, ack }: { problem: Pick<OpenProblem, "id" | "acked" | "ackedBy" | "canAck">; ack: (id: string) => Promise<FormState> }) =>
  p.canAck ? <ActionButton action={() => ack(p.id)} done="Noted. We stop reminding about it.">I&apos;m on it</ActionButton> : p.acked && <Badge>{p.ackedBy ? `${p.ackedBy} is on it` : "Someone is on it"}</Badge>;


/** Worst first. Those somebody works on already go last. */
export function Problems({ problems, opensSites = false, onSite = false, title, empty, ack }: {
  problems: OpenProblem[];
  opensSites?: boolean;
  /** On the page of one site, so its name isn't repeated. */
  onSite?: boolean;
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
              site={!onSite && p.site && (opensSites ? <Link href={`/sites/${p.site.id}`} className="underline-offset-4 hover:underline">{p.site.name}</Link> : p.site.name)}
              action={<WhoIsOnIt problem={p} ack={ack} />}
            >
              {p.text}
              {p.change && opensSites && <> <Link href={p.change} className={textLink}>See what changed</Link></>}
            </ProblemCard>
          ))}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-muted"><CircleCheck size={16} aria-hidden className="text-ok" /> {empty}</p>
      )}
    </Card>
  );
}
