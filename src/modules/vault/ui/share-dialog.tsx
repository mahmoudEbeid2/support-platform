"use client";

import { Send } from "lucide-react";
import { useState, type ReactNode } from "react";
import { withPassword } from "@/ui/confirm-password";
import { CopyButton } from "@/ui/copy-button";
import { Dialog } from "@/ui/dialog";
import { useAction } from "@/ui/form";
import { Button, Field, Input, Notice, Select } from "@/ui/kit";
import { createShareAction, revokeShareAction } from "../actions";
import type { ItemRef } from "../items";

const HOURS = [[1, "1 hour"], [24, "24 hours"], [72, "3 days"], [168, "7 days"]] as const;

/** `open`: the links that nobody opened yet, with their times in words. */
export function ShareDialog({ item, name, open: waiting, trigger }: { item: ItemRef; name: string; open: { id: string; made: string; until: string }[]; trigger?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<{ url: string; pin: string | null; sent: string | false | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [pending, run] = useAction();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setLink(null);
        setError(null);
      }}
      trigger={trigger ?? <Button variant="secondary"><Send /> Share once</Button>}
      title={`Share ${name}`}
      description="A link that shows the username and the password one time. Better than sending them in a chat, where they stay."
    >
      {link ? (
        <div className="space-y-4">
          {link.sent && <Notice tone="ok">The link went to {link.sent}.</Notice>}
          {link.sent === false && <Notice tone="error">The email could not be sent. Copy the link instead.</Notice>}
          <Copyable label="Link" text={link.url} />
          {link.pin && <Copyable label="PIN" text={link.pin} />}
          <Notice tone="warn">{link.pin ? "Send the PIN in another way than the link, for example by phone. " : ""}You can&apos;t see this again. We tell you when it is opened.</Notice>
          <Button variant="secondary" onClick={() => setOpen(false)}>Done</Button>
        </div>
      ) : (
        <form
          method="post" className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (making) return;
            const fd = new FormData(e.currentTarget);
            setMaking(true);
            setError(null);
            const result = (await withPassword(() => createShareAction(item, { hours: Number(fd.get("hours")), pin: fd.get("pin") === "on", to: String(fd.get("to") ?? "") })).catch(() => ({ error: "Something went wrong. Try again." }))) as Awaited<ReturnType<typeof createShareAction>>;
            setMaking(false);
            if (result.link) setLink(result.link);
            else setError(result.error ?? "Something went wrong. Try again.");
          }}
        >
          <Field label="Works for"><Select name="hours" defaultValue={24}>{HOURS.map(([h, label]) => <option key={h} value={h}>{label}</option>)}</Select></Field>
          <label className="flex items-start gap-2 text-fg-2"><input type="checkbox" name="pin" defaultChecked className="mt-1" /><span>Ask for a PIN <span className="type-hint block text-hint">Then the link alone is not enough.</span></span></label>
          <Field label="Email the link to (optional)" hint="Then it always asks for a PIN, which you send another way."><Input name="to" type="email" autoComplete="off" /></Field>
          {error && <Notice tone="error">{error}</Notice>}
          <Button type="submit" disabled={making}>{making ? "Making it…" : "Make the link"}</Button>
          {waiting.length > 0 && (
            <div className="space-y-2 border-t border-line pt-4">
              <p className="type-label text-fg-2">Not opened yet</p>
              <ul className="space-y-2">{waiting.map((w) => <li key={w.id} className="flex flex-wrap items-center justify-between gap-2"><span className="type-hint text-muted">Made {w.made}, works until {w.until}</span><Button variant="secondary" disabled={pending} onClick={() => run(() => revokeShareAction(w.id))}>Take back</Button></li>)}</ul>
            </div>
          )}
        </form>
      )}
    </Dialog>
  );
}

const Copyable = ({ label, text }: { label: string; text: string }) => (
  <div className="space-y-1">
    <p className="type-label text-fg-2">{label}</p>
    <p className="flex items-center gap-2 rounded-control border border-line-strong bg-surface-2 px-3 py-2"><code className="num min-w-0 flex-1 wrap-anywhere">{text}</code><CopyButton text={text} what={label} /></p>
  </div>
);
