import type { DayStatus } from "@/ui/uptime";
import { cn } from "@/ui/cn";

export const Logo = () => (
  <div className="flex items-center gap-2">
    <span aria-hidden className="type-heading flex size-9 items-center justify-center rounded-control bg-brand text-on-brand">S</span>
    <span className="type-title">Support</span>
  </div>
);

const BARS = 60;
/** Made up, and always the same. This page is public, so nothing here may come from a real site. */
const PATTERN: Partial<Record<number, DayStatus>>[] = [{ 17: "warn", 44: "bad" }, { 31: "warn" }, { 8: "bad", 9: "warn", 52: "warn" }];
const looks: Record<DayStatus, string> = { ok: "h-full bg-ok", warn: "h-3/4 bg-warn", bad: "h-1/2 bg-bad", off: "h-1/4 bg-off" };

/** Next to every page before the sign-in. Only decoration. */
export const BrandPanel = () => (
  <aside className="relative hidden flex-col justify-between gap-8 overflow-hidden border-e border-line bg-surface-1 p-10 lg:flex">
    <Logo />
    <div className="flex flex-col items-center gap-14 text-center">
      <div aria-hidden className="relative my-12 flex size-40 items-center justify-center text-brand">
        {[0, 1, 2].map((i) => <span key={i} className="orb-ring absolute inset-0 rounded-full border border-brand" style={{ transform: `scale(${1.25 + i * 0.25})`, opacity: 0.35 - i * 0.12, animationDelay: `${i * -2}s` }} />)}
        <span
          className="heartbeat absolute inset-0 rounded-full"
          style={{
            background: "radial-gradient(circle, color-mix(in srgb, var(--brand) 26%, var(--surface-1)), var(--cat-renewals-bg) 70%)",
            boxShadow: "0 0 48px color-mix(in srgb, var(--brand) 28%, transparent), inset 0 0 0 1px var(--cat-renewals-border)",
          }}
        />
        <svg viewBox="0 0 120 48" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="relative w-28">
          <path d="M4 26h28l7-9 8 17 11-30 10 40 8-18h40" />
        </svg>
      </div>
      <div className="space-y-2">
        <p className="type-title">Know before your clients call.</p>
        <p className="mx-auto max-w-xs text-muted">Uptime, renewals and missing pages for every site you look after.</p>
      </div>
    </div>
    <div aria-hidden className="space-y-3 opacity-25">
      {PATTERN.map((row, r) => (
        <div key={r} className="flex h-5 items-end gap-px">
          {Array.from({ length: BARS }, (_, i) => <span key={i} className={cn("flex-1 rounded-[1px]", looks[row[i] ?? "ok"])} />)}
        </div>
      ))}
    </div>
  </aside>
);
