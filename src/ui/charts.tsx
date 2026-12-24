import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { Card } from "./kit";

/** Which part of the system. Only for charts and KPI icons, never for status or buttons. */
export const CATEGORIES = ["uptime", "speed", "renewals", "content"] as const;
export type Category = (typeof CATEGORIES)[number];
export const categoryColor = (c: Category | "renewals-light") => ({ color: `var(--cat-${c})` });

const share = (v: number, max: number) => (max > 0 ? Math.max(0, v) / max : 0);

/** Thin bars, brighter when higher. `alt` says in words what they show. */
export function Histogram({ values, category, alt, className }: { values: number[]; category: Category; alt: string; className?: string }) {
  const max = Math.max(...values, 0);
  return (
    <svg role="img" aria-label={alt} viewBox={`0 0 ${values.length * 4} 32`} preserveAspectRatio="none" style={categoryColor(category)} className={cn("h-8 w-full", className)}>
      {values.map((v, i) => {
        const h = Math.max(1, share(v, max) * 32);
        return <rect key={i} x={i * 4} y={32 - h} width={2.5} height={h} fill="currentColor" opacity={0.25 + 0.75 * share(v, max)} />;
      })}
    </svg>
  );
}

export function KpiCard({ label, icon: Icon, category, hint, bars, children }: {
  label: string;
  icon: LucideIcon;
  category: Category;
  /** What the number means, in one line. */
  hint: ReactNode;
  /** `caption` says what one bar is: "per hour, today". */
  bars?: { values: number[]; alt: string; caption: string };
  /** The number. */
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-card border border-line bg-surface-1 p-4">
      <h3 className="type-label flex items-center gap-2 text-muted">
        <Icon size={16} aria-hidden style={categoryColor(category)} /> {label}
      </h3>
      <p className="type-number">{children}</p>
      <p className="type-hint text-hint">{hint}</p>
      {bars && (
        <div className="mt-auto space-y-1 pt-1">
          <Histogram values={bars.values} category={category} alt={bars.alt} />
          <p aria-hidden className="type-hint text-hint">{bars.caption}</p>
        </div>
      )}
    </section>
  );
}

export interface Bar {
  /** When or what, such as "14:30". */
  label: string;
  /** Null: nothing was measured. */
  value: number | null;
}

/** Quiet bars with a few that stand out. The highest one gets its value written on it. */
export function BarChart({ title, hint, alt, bars, category, format, empty, highlight = [], started, ticks, actions }: {
  title: string;
  hint: ReactNode;
  /** The same story in words. */
  alt: string;
  bars: Bar[];
  category: Category;
  format: (value: number) => string;
  /** Instead of the chart when nothing was measured. */
  empty: string;
  /** Indexes of the bars that stand out. */
  highlight?: number[];
  /** How many bars have begun. The ones after them are still to come and stay empty. */
  started?: number;
  /** Words under the chart, at the start of a bar. The number of bars is the end of the chart. */
  ticks?: { at: number; label: string }[];
  /** Next to the title: which time it shows. */
  actions?: ReactNode;
}) {
  const max = Math.max(...bars.map((b) => b.value ?? 0), 0);
  const top = max > 0 ? bars.findIndex((b) => b.value === max) : -1;
  const at = ((top + 0.5) / bars.length) * 100;
  if (top < 0) {
    return (
      <Card title={title} hint={hint} actions={actions}>
        <p className="flex h-40 items-center justify-center text-muted">{empty}</p>
      </Card>
    );
  }
  const marks = ticks ?? [0, Math.floor(bars.length / 2), bars.length].map((i) => ({ at: i, label: bars[Math.min(i, bars.length - 1)]!.label }));
  return (
    <Card title={title} hint={hint} actions={actions}>
      <figure>
        <div className="relative h-5">
          <span className="num type-hint absolute whitespace-nowrap text-fg-2" style={{ insetInlineStart: `${at}%`, transform: `translateX(-${at}%)` }}>
            {format(max)} at {bars[top]!.label}
          </span>
        </div>
        <div role="img" aria-label={alt} style={categoryColor(category)} className="flex h-32 items-end gap-px sm:gap-0.5">
          {bars.map((b, i) => started !== undefined && i >= started ? <div key={i} className="flex-1" /> : (
            <div key={i} title={`${b.label}: ${b.value === null ? "not measured" : format(b.value)}`} className="flex h-full flex-1 items-end">
              <div
                className={cn("w-full rounded-t-[2px]", b.value === null ? "bg-surface-3" : highlight.includes(i) ? "bg-current" : "bg-off/50")}
                style={{ height: b.value === null ? 2 : `${Math.max(2, share(b.value, max) * 100)}%` }}
              />
            </div>
          ))}
        </div>
        <figcaption className="num type-hint relative h-6 border-t border-line text-hint" aria-hidden>
          {marks.map((m) => {
            const x = (m.at / bars.length) * 100;
            return <span key={m.at} className="absolute top-2 whitespace-nowrap" style={{ insetInlineStart: `${x}%`, transform: `translateX(-${x}%)` }}>{m.label}</span>;
          })}
        </figcaption>
      </figure>
    </Card>
  );
}

/** "97 of 100" as a ring, with the number in the middle. The dot by the label has the ring's color. */
export function Ring({ value, total, label, hint, category }: {
  value: number;
  total: number;
  label: string;
  hint: string;
  /** The light shade is for the second of two renewals rings side by side. */
  category: Category | "renewals-light";
}) {
  const r = 42;
  const around = 2 * Math.PI * r;
  return (
    <figure className="flex flex-col items-center gap-2 text-center">
      <div className="relative size-28">
        <svg role="img" aria-label={`${label}: ${value} of ${total} sites`} viewBox="0 0 100 100" className="size-full -rotate-90">
          <circle cx={50} cy={50} r={r} fill="none" strokeWidth={8} className="stroke-surface-3" />
          {value > 0 && <circle cx={50} cy={50} r={r} fill="none" strokeWidth={8} stroke="currentColor" strokeDasharray={`${share(value, total) * around} ${around}`} style={categoryColor(category)} />}
        </svg>
        <span aria-hidden className="type-number absolute inset-0 flex items-center justify-center">{value}</span>
      </div>
      <figcaption>
        <p className="type-label flex items-center justify-center gap-1.5"><span aria-hidden className="size-2 rounded-full bg-current" style={categoryColor(category)} /> {label}</p>
        <p className="type-hint text-hint">{hint}</p>
      </figcaption>
    </figure>
  );
}

/** "Site online 98/100" with a thin bar under it. */
export function ShareBar({ label, hint, value, total, category }: { label: string; hint: string; value: number; total: number; category: Category | "renewals-light" }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <p className="type-label">{label}</p>
        <p className="num">{total ? <>{value}<span className="text-muted">/{total}</span></> : <span className="type-hint font-sans text-muted">Not checked yet</span>}</p>
      </div>
      <div aria-hidden className="h-1 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full rounded-full bg-current" style={{ ...categoryColor(category), width: `${share(value, total) * 100}%` }} />
      </div>
      <p className="type-hint text-hint">{hint}</p>
    </div>
  );
}
