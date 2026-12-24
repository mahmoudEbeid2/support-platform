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

export function WaveLine({ values, category, alt, className }: { values: number[]; category: Category; alt: string; className?: string }) {
  const [min, max] = [Math.min(...values), Math.max(...values)];
  const y = (v: number) => (max === min ? 12 : 22 - share(v - min, max - min) * 20);
  const step = 100 / Math.max(1, values.length - 1);
  return (
    <svg role="img" aria-label={alt} viewBox="0 0 100 24" preserveAspectRatio="none" style={categoryColor(category)} className={cn("h-6 w-20", className)}>
      <polyline points={values.map((v, i) => `${i * step},${y(v)}`).join(" ")} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

export function KpiCard({ label, icon: Icon, category, hint, bars, children }: {
  label: string;
  icon: LucideIcon;
  category: Category;
  /** What the number means, in one line. */
  hint: ReactNode;
  bars?: { values: number[]; alt: string };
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
      {bars && <Histogram values={bars.values} category={category} alt={bars.alt} className="mt-auto pt-1" />}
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
export function BarChart({ title, hint, alt, bars, category, format, highlight = [] }: {
  title: string;
  hint: string;
  /** The same story in words. */
  alt: string;
  bars: Bar[];
  category: Category;
  format: (value: number) => string;
  /** Indexes of the bars that stand out. */
  highlight?: number[];
}) {
  const max = Math.max(...bars.map((b) => b.value ?? 0), 0);
  const top = max > 0 ? bars.findIndex((b) => b.value === max) : -1;
  const at = ((top + 0.5) / bars.length) * 100;
  const axis = [0, Math.floor(bars.length / 2), bars.length - 1];
  return (
    <Card title={title} hint={hint}>
      <figure>
        <div className="relative h-5">
          {top >= 0 && (
            <span className="num type-hint absolute whitespace-nowrap text-fg-2" style={{ insetInlineStart: `${at}%`, transform: `translateX(-${at}%)` }}>
              {format(max)} at {bars[top]!.label}
            </span>
          )}
        </div>
        <div role="img" aria-label={alt} style={categoryColor(category)} className="flex h-32 items-end gap-px sm:gap-0.5">
          {bars.map((b, i) => (
            <div key={i} title={`${b.label}: ${b.value === null ? "not measured" : format(b.value)}`} className="flex h-full flex-1 items-end">
              <div
                className={cn("w-full rounded-t-[2px]", b.value === null ? "bg-surface-3" : highlight.includes(i) ? "bg-current" : "bg-off/50")}
                style={{ height: b.value === null ? 2 : `${Math.max(2, share(b.value, max) * 100)}%` }}
              />
            </div>
          ))}
        </div>
        <figcaption className="num type-hint mt-2 flex justify-between text-hint" aria-hidden>
          {axis.map((i) => <span key={i}>{bars[i]?.label}</span>)}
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
