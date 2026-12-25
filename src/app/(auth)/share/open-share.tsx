"use client";

import { Copy, ExternalLink } from "lucide-react";
import { useState } from "react";
import { openShareAction } from "@/modules/vault/actions";
import type { Shared } from "@/modules/vault/shares";
import { CopySetup, MailServers } from "@/modules/vault/ui/setup-card";
import { CopyButton } from "@/ui/copy-button";
import { Button, Field, Input, Notice, textLink } from "@/ui/kit";
import { toast } from "@/ui/toast";

export function OpenShare() {
  const [state, setState] = useState<{ pending?: boolean; error?: string; pin?: "missing" | "wrong"; shared?: Shared }>({});
  if (state.shared) return <Login shared={state.shared} />;
  return (
    <form
      method="post" className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (state.pending) return;
        const pin = String(new FormData(e.currentTarget).get("pin") ?? "").trim();
        setState({ ...state, pending: true, error: undefined });
        // Behind the #, which browsers never send by themselves.
        const answer = await openShareAction(window.location.hash.slice(1), pin).catch(() => ({ error: "Something went wrong. Try again." }));
        setState({ pin: state.pin, ...answer });
        if ("shared" in answer) window.history.replaceState(null, "", window.location.pathname);
      }}
    >
      {state.pin && <Field label="PIN" hint="They sent it to you in another way."><Input name="pin" inputMode="numeric" autoComplete="off" autoFocus required maxLength={10} className="num" /></Field>}
      {state.pin === "wrong" && <Notice tone="error">That PIN isn&apos;t right. After a few wrong ones the link stops working.</Notice>}
      {state.error && <Notice tone="error">{state.error}</Notice>}
      <Button type="submit" disabled={state.pending} className="w-full">{state.pending ? "Opening…" : "Show it once"}</Button>
    </form>
  );
}

function Login({ shared: s }: { shared: Shared }) {
  const line = (label: string, value: string, secret?: boolean) => value && (
    <div className="space-y-1">
      <p className="type-hint text-muted">{label}</p>
      <p className="flex items-center gap-2"><span className={`min-w-0 flex-1 wrap-anywhere ${secret ? "num" : ""}`}>{value}</span><CopyButton text={value} what={label} /></p>
    </div>
  );
  const all = [s.name, s.loginUrl, `Username: ${s.username}`, `Password: ${s.password}`].filter(Boolean).join("\n");
  return (
    <div className="space-y-4">
      <Notice tone="warn">Save it now. When you close or reload this page, it is gone.</Notice>
      <h2 className="type-heading wrap-anywhere">{s.name}</h2>
      {line("Username", s.username)}
      {line("Password", s.password, true)}
      {s.loginUrl && <p><a href={s.loginUrl} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1`}>{s.mail ? "Webmail" : "Login page"} <ExternalLink size={14} aria-hidden /></a></p>}
      <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(all).then(() => toast.success("Copied."), () => toast.error("Your browser didn't allow copying."))}><Copy /> Copy all</Button>
      {s.mail && <div className="space-y-3 border-t border-line pt-4"><h3 className="type-label">For your mail app</h3><MailServers mail={s.mail} /><CopySetup mail={s.mail} /></div>}
    </div>
  );
}
