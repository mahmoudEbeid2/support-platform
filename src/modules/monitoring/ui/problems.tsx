"use client";

import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { FormState } from "@/core/actions";
import type { OpenProblem } from "@/modules/monitoring/dashboard";
import { ActionButton } from "@/ui/form";
import { Badge, Button, Card } from "@/ui/kit";
import { ProblemCard } from "@/ui/status";

const FIRST = 4;

/** Worst first. Those somebody works on already go last. */
export function Problems({ problems, opensSites, ack }: { problems: OpenProblem[]; opensSites: boolean; ack: (id: string) => Promise<FormState> }) {
  const [all, setAll] = useState(false);
  const shown = all ? problems : problems.slice(0, FIRST);
  return (
    <Card
      title="Problems that need you"
      hint={problems.length ? "The worst first" : undefined}
      actions={problems.length > FIRST && (
        <Button variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : `See all ${problems.length} problems`}</Button>
      )}
    >
      {problems.length ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {shown.map((p) => (
            <ProblemCard
              key={p.id}
              tone={p.tone}
              title={p.title}
              site={p.site && (opensSites ? <Link href={`/sites/${p.site.id}/monitoring`} className="underline-offset-4 hover:underline">{p.site.name}</Link> : p.site.name)}
              action={p.canAck ? <ActionButton action={() => ack(p.id)}>I&apos;m on it</ActionButton> : p.acked && <Badge>{p.ackedBy ? `${p.ackedBy} is on it` : "Someone is on it"}</Badge>}
            >
              {p.text}
            </ProblemCard>
          ))}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-muted"><CircleCheck size={16} aria-hidden className="text-ok" /> Nothing needs you right now.</p>
      )}
    </Card>
  );
}
