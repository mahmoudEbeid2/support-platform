import type { ReactNode } from "react";
import { cn } from "./cn";
import { Numbers } from "./kit";

/** `team`: someone did it, so it is neither good nor bad. */
export type TimelineTone = "ok" | "warn" | "bad" | "off" | "team";
const dots: Record<TimelineTone, string> = { ok: "bg-ok", warn: "bg-warn", bad: "bg-bad", off: "bg-off", team: "bg-brand" };

/** What happened, the newest first. The title says it in words, the dot only repeats it. */
export const Timeline = ({ items }: { items: { id: string; tone: TimelineTone; title: string; time: ReactNode; children?: ReactNode }[] }) => (
  <ol className="ms-1 border-s border-line">
    {items.map((i) => (
      <li key={i.id} className="relative pb-4 ps-4 last:pb-0">
        <span aria-hidden className={cn("absolute top-1.5 -start-[4.5px] size-2 rounded-full", dots[i.tone])} />
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <p className="type-label min-w-0 break-words"><Numbers>{i.title}</Numbers></p>
          <div className="type-hint text-hint">{i.time}</div>
        </div>
        {i.children && <div className="mt-1 break-words text-muted">{i.children}</div>}
      </li>
    ))}
  </ol>
);
