"use client";

import { CircleAlert, CircleCheck, Server } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { SecretName } from "@/core/secrets/schema";
import { removeSecretAction } from "@/core/settings/sending-actions";
import type { SecretView, Source } from "@/core/settings/sending";
import { ActionButton } from "@/ui/form";
import { Badge, Button, Notice } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";

/** Where the value that is used now comes from. */
export const SourceNote = ({ source }: { source: Source }) => <>{source === "dashboard" ? "Dashboard" : source === "env" ? "Server env" : "Not set"}</>;

/** Can be written, never read back. */
export function SecretField({ label, name, view, locked, hint }: { label: string; name: SecretName; view: SecretView; locked: boolean; hint?: ReactNode }) {
  const [replacing, setReplacing] = useState(false);
  if (view.source === "dashboard" && !replacing) {
    return (
      <div className="space-y-1">
        <p className="type-label text-fg-2">{label}</p>
        <div className="flex min-h-9 flex-wrap items-center gap-2">
          {view.broken ? <Badge tone="bad" icon={CircleAlert}>Can&apos;t be opened</Badge> : <Badge tone="ok" icon={CircleCheck}>Saved</Badge>}
          <Button variant="secondary" disabled={locked} onClick={() => setReplacing(true)}>Replace</Button>
          <ActionButton variant="danger" action={removeSecretAction.bind(null, name)} title={`Remove the ${label.toLowerCase()}?`} confirm="It can't be shown or brought back. If the server env has one, that one is used from now on.">Remove</ActionButton>
        </div>
        {view.broken ? <Notice tone="error">It was saved with another VAULT_KEY. Type it again, or put the old key back.</Notice> : <p className="type-hint text-hint">Dashboard</p>}
      </div>
    );
  }
  return (
    <PasswordField
      label={label} name="secret" autoComplete="new-password" maxLength={500} disabled={locked}
      placeholder={view.source === "env" ? "Set in the server env" : undefined}
      action={replacing ? <button type="button" className="type-hint rounded-control text-muted hover:text-fg" onClick={() => setReplacing(false)}>Keep the saved one</button> : undefined}
      hint={locked ? "Set up the vault key first." : <>{replacing ? "Takes the place of the saved one." : <SourceNote source={view.source} />}{hint && <> · {hint}</>}</>}
    />
  );
}

/** Whether it worked lately. The times come from the server. */
export function LastTries({ sent, failed, failing, plain, error }: { sent: ReactNode; failed: ReactNode; failing: boolean; plain: string | null; error: string | null }) {
  return (
    <div className="space-y-2">
      <p className="type-hint text-hint">Last sent: {sent ?? "nothing yet"}{failed && <> · Last error: {failed}</>}</p>
      {error && failing && <Notice tone="error" title={plain ?? "The last one could not be sent."}><span className="wrap-anywhere">It said: “{error}”</span></Notice>}
      {error && !failing && <details className="type-hint text-hint"><summary className="w-fit rounded-control">What the last error was</summary><p className="mt-1 wrap-anywhere">{plain && `${plain} `}It said: “{error}”</p></details>}
    </div>
  );
}

export const VaultLocked = ({ problem }: { problem: string }) => <Notice tone="warn" title="Set up the vault key first"><Server size={14} aria-hidden className="me-1 inline" />{problem} Until then, passwords and tokens can only come from the server env.</Notice>;
