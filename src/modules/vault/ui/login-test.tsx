"use client";

import { CircleCheck, CircleDashed, CircleX, Clock, PlugZap } from "lucide-react";
import { ActionButton } from "@/ui/form";
import { cn } from "@/ui/cn";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, tones } from "@/ui/kit";
import { testMailboxAction } from "../actions";
import { LOGIN_WORDS, loginWorks, type LoginPart, type LoginResult } from "../login/words";
import type { MailboxView } from "../mailboxes";

const Part = ({ name, part }: { name: string; part: LoginPart }) => {
  const Icon = part.kind === "works" ? CircleCheck : part.kind === "timeout" ? Clock : part.kind === "off" ? CircleDashed : CircleX;
  return (
    <li className="flex items-start gap-2">
      <Icon size={16} aria-hidden className={cn("mt-0.5 shrink-0", part.kind === "works" ? "text-ok-text" : part.kind === "off" ? "text-muted" : "text-bad-text")} />
      <div className="min-w-0"><span className="type-label text-fg">{name}:</span> <span className="text-fg-2">{LOGIN_WORDS[part.kind]}</span>{part.hint && <p className="type-hint wrap-anywhere text-muted">{part.hint}</p>}</div>
    </li>
  );
};

/** How each server answered, and what to do about it. */
export const LoginReport = ({ result }: { result: LoginResult }) => (
  <ul role="status" className={cn("space-y-2 rounded-control border p-3", tones[loginWorks(result) ? "ok" : "bad"])}>
    <Part name="Incoming" part={result.incoming} />
    <Part name="Outgoing" part={result.outgoing} />
  </ul>
);

export function LoginBadge({ box: b, tz }: { box: MailboxView; tz: string }) {
  if (!b.hasPassword) return null;
  if (!b.loginStatus || !b.loginTestedAt) return <Badge tone="off" icon={CircleDashed}>Login not tested yet</Badge>;
  const works = b.loginStatus === "works";
  return <Badge tone={works ? "ok" : "bad"} icon={works ? CircleCheck : CircleX}>{works ? "Login works" : "Login failed"} · tested <RelativeTime date={b.loginTestedAt} exact={formatDate(b.loginTestedAt, tz)} /></Badge>;
}

export const TestLogin = ({ id }: { id: string }) => <ActionButton action={testMailboxAction.bind(null, id)}><PlugZap /> Test login</ActionButton>;
