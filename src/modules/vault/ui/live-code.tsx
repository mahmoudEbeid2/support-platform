"use client";

import { Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { withPassword } from "@/ui/confirm-password";
import { Button } from "@/ui/kit";
import { toast } from "@/ui/toast";
import { codeAction, type Code } from "../actions";
import { CODES_SECONDS } from "../constants";

/** "695 032" */
export const grouped = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code);

const R = 9;
const ROUND = 2 * Math.PI * R;
/** How much of the period is left. */
const Ring = ({ left, period }: { left: number; period: number }) => (
  <svg viewBox="0 0 24 24" aria-hidden className={`size-6 shrink-0 -rotate-90 ${left <= 5 ? "text-warn-text" : "text-brand"}`}>
    <circle cx={12} cy={12} r={R} fill="none" strokeWidth={3} className="stroke-surface-3" />
    <circle cx={12} cy={12} r={R} fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeDasharray={ROUND} strokeDashoffset={ROUND * (1 - left / period)} />
  </svg>
);

type Shown = Code & { until: number };

/** The code is made on the server when someone asks. It keeps changing for a short time, then it is hidden again. */
export function LiveCode({ accountId, canOpen }: { accountId: string; canOpen: boolean }) {
  const [code, setCode] = useState<Shown | null>(null);
  const [left, setLeft] = useState(0);
  const [pending, setPending] = useState(false);
  const closes = useRef(0);
  const asking = useRef(false);

  const ask = async (first: boolean) => {
    if (asking.current) return null;
    asking.current = true;
    try {
      const result = await (first ? withPassword(() => codeAction(accountId)) : codeAction(accountId)) as Awaited<ReturnType<typeof codeAction>>;
      if (!result.code) {
        setCode(null);
        toast.error(result.error ?? "Something went wrong. Try again.");
        return null;
      }
      const next = { ...result.code, until: Date.now() + result.code.leftMs };
      if (first) closes.current = Date.now() + CODES_SECONDS * 1000;
      setLeft(Math.ceil(result.code.leftMs / 1000));
      setCode(next);
      return next;
    } catch {
      setCode(null);
      toast.error("Something went wrong. Try again.");
      return null;
    } finally {
      asking.current = false;
    }
  };
  const again = useRef(ask);
  useEffect(() => void (again.current = ask));
  useEffect(() => {
    if (!code) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setLeft(Math.max(0, Math.ceil((code.until - now) / 1000)));
      if (now >= closes.current) setCode(null);
      else if (now >= code.until) void again.current(false);
    }, 250);
    return () => clearInterval(timer);
  }, [code]);

  const open = async () => {
    setPending(true);
    const next = await ask(true);
    setPending(false);
    return next;
  };
  const copy = async () => {
    // One that ends now is no use in another window.
    const now = code && code.until - Date.now() > 1000 ? code : await open();
    if (!now) return;
    try {
      await navigator.clipboard.writeText(now.code);
      toast.success("The code is copied.");
    } catch {
      toast.error("Your browser didn't allow copying. Type it yourself.");
    }
  };

  if (!canOpen) return <span className="type-hint text-hint">Only for the people who may see 2FA codes</span>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="flex min-w-32 items-center gap-2">
        {code && <Ring left={left} period={code.period} />}
        <code className={`num ${code ? "type-heading" : ""} whitespace-nowrap text-fg`}>{code ? grouped(code.code) : "••• •••"}</code>
        {code && <span className="sr-only">Changes in {left} seconds</span>}
      </span>
      {code ? <Button variant="secondary" onClick={() => setCode(null)}><EyeOff /> Hide</Button> : <Button variant="secondary" disabled={pending} onClick={() => void open()}><Eye /> {pending ? "Opening…" : "Show code"}</Button>}
      <Button variant="secondary" disabled={pending} onClick={() => void copy()}><Copy /> Copy</Button>
    </div>
  );
}
