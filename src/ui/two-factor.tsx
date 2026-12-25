"use client";

import { Check, Copy, Download } from "lucide-react";
import { useState, useTransition, type ReactNode } from "react";
import { finishSetupAction, finishTwoFactorAction, startTwoFactorAction } from "@/core/two-factor/actions";
import { withPassword } from "./confirm-password";
import { Button, Field, Input, Notice } from "./kit";
import { toast } from "./toast";

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button variant="secondary" onClick={() => navigator.clipboard.writeText(text).then(() => {
      setDone(true);
      setTimeout(() => setDone(false), 2000);
    })}>{done ? <Check /> : <Copy />} {done ? "Copied" : label}</Button>
  );
}

/** Shown once, right after they were made. */
export function BackupCodes({ codes, done }: { codes: string[]; done: ReactNode }) {
  const file = `data:text/plain;charset=utf-8,${encodeURIComponent(`Backup codes. Each one works once.\n\n${codes.join("\n")}\n`)}`;
  return (
    <div className="space-y-4">
      <Notice tone="warn" title="Save these backup codes now">You can&apos;t see them again. Each one signs you in once, when you don&apos;t have your phone. Keep them where you keep important papers, not on the same phone.</Notice>
      <ul className="num grid grid-cols-1 gap-x-6 gap-y-1 rounded-control border border-line bg-surface-2 p-4 sm:grid-cols-2">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="flex flex-wrap gap-2">
        <CopyButton text={codes.join("\n")} label="Copy all" />
        <a href={file} download="backup-codes.txt" className="type-label inline-flex h-9 items-center gap-2 rounded-control border border-line-strong bg-surface-2 px-3 hover:bg-surface-3 [&_svg]:size-4"><Download /> Download</a>
        {done}
      </div>
    </div>
  );
}

/** Scan, type the code, save the backup codes. */
export function TwoFactorSetup({ start = "Set up 2FA", done, onDone }: { start?: string; done: string; onDone: () => void }) {
  const [step, setStep] = useState<{ secret: string; qr: { size: number; path: string } } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string>();
  const [pending, run] = useTransition();
  if (codes) return <BackupCodes codes={codes} done={<Button disabled={pending} onClick={() => run(async () => {
    const r = await finishSetupAction();
    if (r?.error) toast.error(r.error);
    onDone();
  })}>{pending ? "Working…" : done}</Button>} />;
  if (!step) {
    return (
      <div className="space-y-4">
        {error && <Notice tone="error">{error}</Notice>}
        <Button disabled={pending} onClick={() => run(async () => {
          const r: Awaited<ReturnType<typeof startTwoFactorAction>> = (await withPassword(startTwoFactorAction)) ?? {};
          if (r.secret && r.qr) setStep({ secret: r.secret, qr: r.qr });
          setError(r.error);
        })}>{pending ? "Working…" : start}</Button>
      </div>
    );
  }
  return (
    <form
      method="post"
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const code = String(new FormData(e.currentTarget).get("code") ?? "");
        run(async () => {
          const r: Awaited<ReturnType<typeof finishTwoFactorAction>> = (await withPassword(() => finishTwoFactorAction(code))) ?? {};
          if (r.codes) setCodes(r.codes);
          setError(r.error);
        });
      }}
    >
      <p className="text-fg-2">1. Scan this with an authenticator app, such as Google Authenticator, Microsoft Authenticator or 1Password.</p>
      <svg viewBox={`0 0 ${step.qr.size} ${step.qr.size}`} role="img" aria-label="QR code for the authenticator app" shapeRendering="crispEdges" className="w-48 rounded-control bg-fg text-bg"><path d={step.qr.path} fill="currentColor" /></svg>
      <details className="text-muted"><summary className="type-label w-fit rounded-control">Can&apos;t scan it?</summary>
        <p className="mt-2">Type this key in the app:</p>
        <p className="num mt-1 wrap-anywhere text-fg">{step.secret.match(/.{1,4}/g)!.join(" ")}</p>
      </details>
      <Field label="2. Type the 6 digits the app shows"><CodeInput /></Field>
      {error && <Notice tone="error">{error}</Notice>}
      <Button type="submit" disabled={pending}>{pending ? "Checking…" : "Turn on 2FA"}</Button>
    </form>
  );
}

export const CodeInput = ({ focus = true }: { focus?: boolean }) => <Input name="code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={20} autoFocus={focus} required className="num" />;
