import { cva, type VariantProps } from "class-variance-authority";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";

export const buttonStyle = cva(
  "inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-md px-3.5 text-sm font-medium disabled:opacity-50",
  {
    variants: {
      variant: {
        primary: "bg-accent text-accent-ink hover:opacity-90",
        outline: "border border-line bg-panel hover:bg-bg",
        danger: "border border-line bg-panel text-danger hover:bg-bg",
        ghost: "px-2 text-muted hover:text-ink",
      },
    },
    defaultVariants: { variant: "primary" },
  },
);
export type ButtonVariant = VariantProps<typeof buttonStyle>["variant"];

export const Button = ({ variant, className, ...p }: ComponentProps<"button"> & { variant?: ButtonVariant }) => (
  <button type="button" {...p} className={cn(buttonStyle({ variant }), className)} />
);

export const LinkButton = ({ variant, className, ...p }: ComponentProps<typeof Link> & { variant?: ButtonVariant }) => (
  <Link {...p} className={cn(buttonStyle({ variant }), className)} />
);

const control = "w-full rounded-md border border-line bg-panel px-3 text-sm placeholder:text-muted disabled:opacity-60";
export const Input = ({ className, ...p }: ComponentProps<"input">) => <input {...p} className={cn(control, "h-9", className)} />;
export const Select = ({ className, ...p }: ComponentProps<"select">) => <select {...p} className={cn(control, "h-9", className)} />;
export const Textarea = ({ className, ...p }: ComponentProps<"textarea">) => (
  <textarea rows={4} {...p} className={cn(control, "py-2", className)} />
);

/** The label wraps the control, so they are always connected. The hint stays out of the field's name. */
export const Field = ({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) => (
  <div className={cn("space-y-1.5", className)}>
    <label className="block space-y-1.5">
      <span className="block font-medium">{label}</span>
      {children}
    </label>
    {hint && <p className="text-xs text-muted">{hint}</p>}
  </div>
);

export const Card = ({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={cn("rounded-lg border border-line bg-panel p-5", className)}>
    {(title || actions) && (
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {actions}
      </div>
    )}
    {children}
  </section>
);

export const PageHeader = ({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) => (
  <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
    <div className="min-w-0">
      <h1 className="text-xl font-semibold break-words">{title}</h1>
      {sub && <p className="mt-1 text-muted">{sub}</p>}
    </div>
    <div className="flex flex-wrap items-start gap-2">{children}</div>
  </header>
);

const tones = { neutral: "text-muted", good: "text-accent", warn: "text-warn", bad: "text-danger" };
export type Tone = keyof typeof tones;
export const Badge = ({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) => (
  <span className={cn("inline-flex items-center rounded-full border border-current/30 px-2 py-0.5 text-xs font-medium whitespace-nowrap", tones[tone])}>
    {children}
  </span>
);

export const Table = ({ head, children }: { head: string[]; children: ReactNode }) => (
  <div className="overflow-x-auto rounded-lg border border-line bg-panel">
    <table className="w-full text-left [&_td]:border-t [&_td]:border-line [&_td]:px-4 [&_td]:py-2.5 [&_td]:align-top">
      <thead>
        <tr>{head.map((h, i) => <th key={i} className="px-4 py-2.5 text-xs font-medium whitespace-nowrap text-muted">{h}</th>)}</tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="rounded-lg border border-dashed border-line px-6 py-12 text-center text-muted">{children}</div>
);

export const Notice = ({ tone, children }: { tone: "ok" | "error" | "warn"; children: ReactNode }) => (
  <p
    role={tone === "error" ? "alert" : "status"}
    className={cn(
      "rounded-md border border-current/30 px-3 py-2 text-sm break-words",
      tone === "ok" ? "text-accent" : tone === "error" ? "text-danger" : "text-warn",
    )}
  >
    {children}
  </p>
);

export const textLink = "font-medium text-accent underline-offset-4 hover:underline";

export const Details = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-6 gap-y-2.5">
    {items.map(([k, v]) => (
      <div key={k} className="contents">
        <dt className="text-muted">{k}</dt>
        <dd className="min-w-0 break-words">{v || "–"}</dd>
      </div>
    ))}
  </dl>
);
