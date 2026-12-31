"use client";

import { CircleCheck, CircleDashed, CircleX, ExternalLink, Inbox, MailWarning, Send, ShieldCheck, TriangleAlert, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { AutoRefresh } from "@/ui/auto-refresh";
import { CopyButton } from "@/ui/copy-button";
import { ActionButton } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, textLink, type Tone } from "@/ui/kit";
import { cn } from "@/ui/cn";
import { spamCheckAction, spamTestAction } from "../actions";
import { LOGIN_WORDS } from "../login/words";
import type { MailboxView } from "../mailboxes";
import type { SiteSpam } from "../spam/service";
import { AUTH_LABELS, checkLabel, testLabel, type DnsRecord, type SpamTone } from "../spam/words";

const ICONS: Record<SpamTone, LucideIcon> = { ok: CircleCheck, warn: TriangleAlert, bad: CircleX, off: CircleDashed };
const TEXT: Record<SpamTone, string> = { ok: "text-ok-text", warn: "text-warn-text", bad: "text-bad-text", off: "text-muted" };
const WORDS: Record<SpamTone, string> = { ok: "Fine", warn: "Could be better", bad: "Wrong", off: "Couldn't check" };
const badge = (tone: SpamTone): Tone => tone;

const Line = ({ tone, title, children }: { tone: SpamTone; title: string; children: ReactNode }) => {
  const Icon = ICONS[tone];
  return (
    <li className="flex items-start gap-2">
      <Icon size={16} aria-hidden className={cn("mt-0.5 shrink-0", TEXT[tone])} />
      <div className="min-w-0 flex-1 space-y-1"><p className="wrap-anywhere text-fg-2"><span className="type-label text-fg">{title}:</span><span className="sr-only"> {WORDS[tone]}.</span> {children}</p></div>
    </li>
  );
};

/** The exact record, with a button for each part. */
const Record = ({ record: r }: { record: DnsRecord }) => (
  <span className="mt-1 block rounded-control border border-line bg-surface-2 p-2">
    {([["Type", r.type], ["Name", r.name], ["Value", r.value]] as const).map(([label, text]) => (
      <span key={label} className="flex items-center gap-2"><span className="type-hint w-12 shrink-0 text-muted">{label}</span><code dir="ltr" className="num min-w-0 wrap-anywhere text-fg">{text}</code>{label !== "Type" && <CopyButton text={text} what={label} />}</span>
    ))}
  </span>
);

const running = (b: MailboxView) => b.spamTestState === "queued" || b.spamTestState === "running";

export function SpamButtons({ box: b, seed }: { box: MailboxView; seed: boolean }) {
  return (
    <>
      <ActionButton action={spamCheckAction.bind(null, b.id)}><ShieldCheck /> Spam check</ActionButton>
      {b.canTest && seed && !running(b) && <ActionButton action={spamTestAction.bind(null, b.id)} title="Send a real email?" confirm={`One short email goes from ${b.address} to our own test inbox, and is deleted there after we looked where it landed.`}><Send /> Send test</ActionButton>}
    </>
  );
}

/** What we know about whether the emails of a mailbox arrive. */
export function SpamReport({ box: b, tz }: { box: MailboxView; tz: string }) {
  const label = checkLabel([b.spamCheck]);
  const test = b.spamTest && testLabel(b.spamTest);
  if (!label && !test && !b.spamTestState) return null;
  const c = b.spamCheck;
  const listed = c?.lists.filter((l) => l.state === "listed") ?? [];
  const silent = c?.lists.filter((l) => l.state === "unknown") ?? [];
  const when = (at: Date | null) => at && <RelativeTime date={at} exact={formatDate(at, tz)} />;
  return (
    <div className="space-y-2">
      {running(b) && <AutoRefresh seconds={5} />}
      <div className="flex flex-wrap items-center gap-2">
        {running(b) ? <Badge tone="neutral" icon={Send}>Test email on its way…</Badge>
          : test ? <Badge tone={badge(test.tone)} icon={b.spamTest!.folder === "inbox" ? Inbox : MailWarning}>{test.text} · {when(b.spamTestAt)}</Badge>
          : b.spamTestState === "failed" && <Badge tone="off" icon={CircleDashed}>The test stopped. Try again</Badge>}
      </div>
      {b.spamTest?.error && !running(b) && <p className="type-hint wrap-anywhere text-muted">{LOGIN_WORDS[b.spamTest.error.part.kind]}. {b.spamTest.error.part.hint}</p>}
      {c && label && (
        <details open={label.tone === "bad" || undefined}>
          <summary className="w-fit max-w-full rounded-control"><Badge tone={badge(label.tone)} icon={ICONS[label.tone]} className="max-w-full whitespace-normal">{label.text}</Badge> <span className="type-hint text-hint">checked {when(b.spamCheckedAt)}</span></summary>
          <ul className="mt-3 space-y-3">
            {c.items.map((i) => <Line key={i.key} tone={i.tone} title={AUTH_LABELS[i.key]}>{i.text}{i.record && <Record record={i.record} />}</Line>)}
            <Line tone={listed.length ? "bad" : silent.length === c.lists.length ? "off" : "ok"} title="Blocklists">
              {listed.length ? "" : silent.length === c.lists.length ? "None of them answered us." : "Not listed anywhere."}
              {c.sender && ` The emails leave from ${c.sender}, which uses many addresses, so we look up the domain only.`}
              {listed.map((l) => <span key={l.list} className="block">Listed on {l.list} ({l.target}). {l.meaning} {l.link && <a href={l.link} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1`}>Ask for the removal <ExternalLink size={12} aria-hidden /></a>}</span>)}
              {silent.length > 0 && silent.length < c.lists.length && <span className="type-hint block text-muted">Couldn&apos;t check: {silent.map((l) => l.list).join(", ")}</span>}
            </Line>
            {b.spamTest?.folder && (b.spamTest.ip || b.spamTest.selector || b.spamTest.score) && <li className="type-hint wrap-anywhere text-muted">The last test email: {[b.spamTest.ip && `sent from ${b.spamTest.ip}`, b.spamTest.selector && `signed with ${b.spamTest.selector}._domainkey`, b.spamTest.score && `spam score ${b.spamTest.score}`].filter(Boolean).join(", ")}</li>}
          </ul>
        </details>
      )}
    </div>
  );
}

/** For a whole site, in one line. */
export const SiteSpamLine = ({ spam: s, href, tz }: { spam: SiteSpam; href?: string; tz: string }) => (
  <p className="flex flex-wrap items-center gap-2">
    <Badge tone={badge(s.tone)} icon={ICONS[s.tone]} className="max-w-full whitespace-normal">Emails: {s.text}</Badge>
    {s.checkedAt && <span className="type-hint text-hint">checked <RelativeTime date={s.checkedAt} exact={formatDate(s.checkedAt, tz)} /></span>}
    {href && <Link href={href} className={`${textLink} type-hint`}>Mailboxes</Link>}
  </p>
);
