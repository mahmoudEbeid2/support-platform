import { cva, type VariantProps } from "class-variance-authority";
import { CircleAlert, CircleCheck, Inbox, TriangleAlert, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";

/* ---------- Buttons ---------- */

export const buttonStyle = cva(
  "type-label inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-control border border-transparent px-3 whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        /** The one thing to do here. At most one per view. */
        primary: "bg-brand text-on-brand hover:not-disabled:opacity-90",
        secondary: "border-line-strong bg-surface-2 text-fg hover:not-disabled:bg-surface-3",
        ghost: "text-muted hover:not-disabled:bg-surface-3 hover:not-disabled:text-fg",
        /** Always behind a confirmation: use `ActionButton` with `confirm`, or `ConfirmDialog`. */
        danger: "border-bad-border bg-bad-bg text-bad-text hover:not-disabled:border-bad",
      },
      size: { md: "", icon: "w-9 px-0" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);
type ButtonLook = VariantProps<typeof buttonStyle>;
export type ButtonVariant = NonNullable<ButtonLook["variant"]>;

export const Button = ({ variant, size, className, ...p }: ComponentProps<"button"> & ButtonLook) => (
  <button type="button" {...p} className={cn(buttonStyle({ variant, size }), className)} />
);

export const LinkButton = ({ variant, size, className, ...p }: ComponentProps<typeof Link> & ButtonLook) => (
  <Link {...p} className={cn(buttonStyle({ variant, size }), className)} />
);

/* ---------- Form controls ---------- */

export const controlStyle =
  "w-full rounded-control border border-line-strong bg-surface-2 px-3 text-fg placeholder:text-hint disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-bad";
/** On or off, in a form like a checkbox. */
export const Switch = ({ className, ...p }: Omit<ComponentProps<"input">, "type" | "role">) => (
  <input
    {...p}
    type="checkbox"
    role="switch"
    className={cn("h-5 w-9 shrink-0 appearance-none rounded-full border border-line-strong bg-surface-3 p-0.5 transition-colors before:block before:size-3.5 before:rounded-full before:bg-muted before:transition-[margin] checked:border-brand checked:bg-brand checked:before:ms-4 checked:before:bg-on-brand", className)}
  />
);
export const Input = ({ className, ...p }: ComponentProps<"input">) => (
  <input
    {...p}
    className={cn(
      controlStyle, "h-9", (p.type === "number" || p.type === "date") && "num",
      p.type === "file" && "py-1 ps-1 file:me-3 file:h-6.5 file:cursor-pointer file:rounded-control file:border-0 file:bg-surface-3 file:px-3 file:text-fg", className,
    )}
  />
);
/** The browser's own list, for forms. `SelectMenu` is the styled one, for filters. */
export const Select = ({ className, ...p }: ComponentProps<"select">) => <select {...p} className={cn(controlStyle, "h-9", className)} />;
export const Textarea = ({ className, ...p }: ComponentProps<"textarea">) => (
  <textarea rows={4} {...p} className={cn(controlStyle, "py-2", className)} />
);

/** The label wraps the control, so they are always connected. The hint stays out of the field's name. */
export const Field = ({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) => (
  <div className={cn("space-y-1", className)}>
    <label className="block space-y-1">
      <span className="type-label block text-fg-2">{label}</span>
      {children}
    </label>
    {hint && <p className="type-hint text-hint">{hint}</p>}
  </div>
);

/** Puts the numbers of a text in the mono font: "Expired 4 days ago". Not the ones inside a word or a domain. */
export const Numbers = ({ children }: { children: string }) =>
  children.split(/(?<![\w.-])(\d[\d.,:]*)(?![A-Za-z])/).map((part, i) => (i % 2 ? <span key={i} className="num">{part}</span> : part));

/* ---------- Boxes ---------- */

export const Card = ({ id, title, hint, actions, children, className }: { id?: string; title?: ReactNode; hint?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) => (
  <section id={id} className={cn("rounded-card border border-line bg-surface-1 p-4", id && "scroll-mt-20", className)}>
    {(title || actions) && (
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="type-heading">{title}</h2>
          {hint && <p className="type-hint text-hint">{hint}</p>}
        </div>
        {actions}
      </div>
    )}
    {children}
  </section>
);

export const PageHeader = ({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) => (
  <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
    <div className="min-w-0">
      <h1 className="type-title break-words">{title}</h1>
      {sub && <div className="mt-1 text-muted">{sub}</div>}
    </div>
    <div className="flex flex-wrap items-start gap-2">{children}</div>
  </header>
);

/** Status tints. `neutral` says nothing about status: roles, tags, sources. */
export const tones = {
  neutral: "border-line-strong bg-surface-2 text-fg-2",
  ok: "border-ok-border bg-ok-bg text-ok-text",
  warn: "border-warn-border bg-warn-bg text-warn-text",
  bad: "border-bad-border bg-bad-bg text-bad-text",
  off: "border-off-border bg-off-bg text-off-text",
};
export type Tone = keyof typeof tones;

export const Badge = ({ tone = "neutral", icon: Icon, className, children }: { tone?: Tone; icon?: LucideIcon; className?: string; children: ReactNode }) => (
  <span className={cn("type-hint inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium whitespace-nowrap", tones[tone], className)}>
    {Icon && <Icon size={12} aria-hidden className="shrink-0" />}
    {children}
  </span>
);

/** A column that hides on small screens has the same class on its cells: `max-lg:hidden`. */
type Column = { label: ReactNode; className: string };
const isColumn = (h: ReactNode | Column): h is Column => typeof h === "object" && h !== null && "className" in h;

export const Table = ({ head, children }: { head: (ReactNode | Column)[]; children: ReactNode }) => (
  <div className="overflow-x-auto rounded-card border border-line bg-surface-1">
    <table className="w-full text-start [&_td]:border-t [&_td]:border-line [&_td]:px-4 [&_td]:py-3 [&_td]:align-top [&_tbody_tr:hover]:bg-surface-3">
      <thead>
        <tr>{head.map((h, i) => <th key={i} scope="col" className={cn("type-label px-4 py-3 text-start whitespace-nowrap text-muted", isColumn(h) && h.className)}>{isColumn(h) ? h.label : h}</th>)}</tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

/** One sentence, and what to do about it. */
export const Empty = ({ icon: Icon = Inbox, action, children }: { icon?: LucideIcon; action?: ReactNode; children: ReactNode }) => (
  <div className="flex flex-col items-center gap-3 rounded-card border border-dashed border-line-strong px-6 py-12 text-center text-muted">
    <Icon size={24} aria-hidden className="text-hint" />
    <p>{children}</p>
    {action}
  </div>
);

/** Instead of a page: not found, no access, or an error. */
export const PageMessage = ({ icon: Icon, tone, title, action, children }: { icon: LucideIcon; tone?: "bad"; title: string; action: ReactNode; children: ReactNode }) => (
  <section className="mx-auto my-12 flex w-full max-w-md flex-col items-center gap-3 rounded-card border border-line bg-surface-1 px-6 py-12 text-center">
    <span className={cn("rounded-full border p-3", tones[tone ?? "neutral"])}><Icon size={24} aria-hidden /></span>
    <h1 className="type-title">{title}</h1>
    <p className="text-muted">{children}</p>
    <div className="mt-2">{action}</div>
  </section>
);

export const initials = (name: string) => name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
export const Avatar = ({ name }: { name: string }) => (
  <span aria-hidden className="type-hint flex size-7 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-2 font-medium text-fg-2">{initials(name)}</span>
);

const noticeIcons = { ok: CircleCheck, warn: TriangleAlert, error: CircleAlert };
/** Only the icon and the title have the status color, so long text stays easy to read. */
export const Notice = ({ tone, title, children }: { tone: "ok" | "error" | "warn"; title?: string; children: ReactNode }) => {
  const Icon = noticeIcons[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cn("flex items-start gap-2 rounded-control border px-3 py-2", tones[tone === "error" ? "bad" : tone])}>
      <Icon size={16} aria-hidden className="mt-0.5 shrink-0" />
      <div className="min-w-0 break-words">
        {title && <p className="font-medium">{title}</p>}
        <p className="text-fg-2">{children}</p>
      </div>
    </div>
  );
};

/** Holds the place while something loads. It doesn't move. */
export const Skeleton = ({ className }: { className?: string }) => <div aria-hidden className={cn("rounded-control bg-surface-3", className)} />;

export const textLink = "font-medium text-brand underline-offset-4 hover:underline";

export const Details = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-6 gap-y-2">
    {items.map(([k, v]) => (
      <div key={k} className="contents">
        <dt className="text-muted">{k}</dt>
        <dd className="min-w-0 break-words">{v || <span className="text-hint">–</span>}</dd>
      </div>
    ))}
  </dl>
);
