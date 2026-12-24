import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { Numbers, textLink } from "./kit";

export type AnswerTone = "ok" | "warn" | "bad" | "off" | "neutral";
const colors: Record<AnswerTone, string> = { ok: "text-ok-text", warn: "text-warn-text", bad: "text-bad-text", off: "text-muted", neutral: "text-fg" };

/** A question people ask, and its answer in one line. */
export const Question = ({ question, answer, tone, hint, children }: { question: string; answer: string; tone: AnswerTone; hint?: ReactNode; children?: ReactNode }) => (
  <div className="flex flex-wrap items-start justify-between gap-3">
    <div className="min-w-0 space-y-1">
      <h2 className="type-label text-muted">{question}</h2>
      <p className={cn("type-title break-words", colors[tone])}><Numbers>{answer}</Numbers></p>
      {hint && <div className="type-hint text-hint">{hint}</div>}
    </div>
    {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
  </div>
);

/** One area of a site. The rest of it is behind the link. */
export const QuestionCard = ({ href, more, children, ...q }: Omit<Parameters<typeof Question>[0], "children"> & {
  href: string;
  /** The word on the link: "Uptime". */
  more: string;
  children?: ReactNode;
}) => (
  <section className="flex flex-col gap-3 rounded-card border border-line bg-surface-1 p-4">
    <Question {...q} />
    {children}
    <Link href={href} className={cn(textLink, "mt-auto inline-flex items-center gap-1 self-start rounded-control")}>{more} <ArrowRight size={14} aria-hidden className="rtl:rotate-180" /></Link>
  </section>
);
