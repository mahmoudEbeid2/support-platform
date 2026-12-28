"use client";

import { Check, CircleCheck, CircleHelp, CircleX, Copy, Link2, Paperclip, Radar, RotateCw, Siren } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { FormState } from "@/core/actions";
import { Dialog } from "@/ui/dialog";
import { ActionButton } from "@/ui/form";
import { Badge, Button, Notice, Numbers, Skeleton, Table, textLink } from "@/ui/kit";
import { Question } from "@/ui/question";
import { Segmented } from "@/ui/segmented";
import { toast } from "@/ui/toast";
import type { ReachAnswer } from "../reach/service";
import type { Where } from "../spread/service";
import { spreadCounts, spreadSummary } from "../spread/words";
import { WhereTable } from "./where";
import { counts, LANGS, replyText, VERDICTS, type Lang, type Place, type PlaceState } from "../reach/words";

export type LookAnswer = { value: ReachAnswer & { /** Of the open problem. */ ticket: number | null; dns: Where["dns"] }; error?: undefined } | { value?: undefined; error: string };
export interface ReachActions {
  look: () => Promise<LookAnswer>;
  /** Runs the real check, which opens the incident and tells people. */
  report?: () => Promise<FormState>;
  /** The ticket it is asked from. */
  from?: number;
  /** Saves the result as it is now in this ticket. */
  keep?: () => Promise<FormState>;
  /** Ties this ticket to the incident that is open. */
  attach?: () => Promise<FormState>;
}

const STATE = { up: { tone: "ok", label: "Works", icon: CircleCheck }, down: { tone: "bad", label: "Down", icon: CircleX }, unknown: { tone: "off", label: "Can't tell", icon: CircleHelp } } as const;
const State = ({ state }: { state: PlaceState }) => <Badge tone={STATE[state].tone} icon={STATE[state].icon}>{STATE[state].label}</Badge>;

export function ReallyDown({ siteId, ...actions }: { siteId: string } & ReachActions) {
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<LookAnswer | null>(null);
  const look = async () => {
    setAnswer(null);
    setAnswer(await actions.look().catch(() => ({ error: "We couldn't run the check. Try again." })));
  };
  return (
    <Dialog
      open={open} onOpenChange={(on) => { setOpen(on); if (on) void look(); }} title="Is it really down?" description="We look at the site right now. Nobody is alerted." className="max-w-2xl"
      trigger={<Button variant="secondary"><Radar /> Is it really down?</Button>}
    >
      {!answer ? (
        <div role="status" className="space-y-3">
          <p className="text-muted">Looking from our server and from other countries. It takes up to 20 seconds.</p>
          <Skeleton className="h-8 w-48" /><Skeleton className="h-32" />
        </div>
      ) : answer.error !== undefined ? (
        <div className="space-y-4"><Notice tone="error">{answer.error}</Notice><Button variant="secondary" onClick={look}><RotateCw /> Try again</Button></div>
      ) : <Result answer={answer.value} siteId={siteId} again={look} keep={actions.keep} report={actions.report} attach={answer.value.ticket !== null && answer.value.ticket === actions.from ? undefined : actions.attach} />}
    </Dialog>
  );
}

function Result({ answer: { result: r, problem, ticket, dns }, siteId, again, report, keep, attach }: { answer: NonNullable<LookAnswer["value"]>; siteId: string; again: () => void } & Pick<ReachActions, "report" | "keep" | "attach">) {
  const { up, all } = counts(r);
  const v = VERDICTS[r.verdict];
  const { ours, external } = r;
  const we: Place = { name: "Our server", state: ours.state === "down" ? "down" : ours.state === "unsure" ? "unknown" : "up", ms: ours.ms, ip: r.ips[0] ?? null, note: ours.state === "blocked" ? `Answers, but refuses our checks (${ours.note})` : ours.note };
  const spread = dns && spreadSummary(dns.result, dns.changedAt, Date.parse(dns.at));
  // It opens where DNS is right, so it isn't down: the new address is still on its way.
  const moving = !!dns && spreadCounts(dns.result).wrong > 0 && ours.state !== "down" && ours.state !== "unsure";
  const bad = !moving && (r.verdict === "down" || r.verdict === "partly");
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Question question="Is it down?" answer={moving && r.verdict !== "up" ? "No, but DNS is wrong in some places" : v.title} tone={moving ? "warn" : v.tone} hint={all > 1 ? <Numbers>{`Works from ${up} of ${all} places`}</Numbers> : ours.state === "unsure" ? ours.note : "From our server"} />
        <div className="flex flex-wrap gap-2">{keep && dns && <ActionButton action={keep} done="Attached to this ticket."><Paperclip /> Attach this result</ActionButton>}<Button variant="ghost" onClick={again}><RotateCw /> Look again</Button></div>
      </div>
      {external.state === "failed" && <Notice tone="warn">The service that looks from other countries didn&apos;t answer. This is only what our server sees.</Notice>}
      {external.state === "limited" && <Notice tone="warn">We asked the other countries many times in the last hour. This is only what our server sees.</Notice>}
      {external.state === "off" && <p className="type-hint text-hint">Only our server looked. The check from other countries can be turned on in Settings, by an Owner.</p>}
      {bad && (
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-surface-2 p-4">
          {problem ? (
            <>
              <p className="min-w-0 flex-1 basis-60 text-fg-2">The monitor knows about it. <Link href={ticket ? `/tickets/${ticket}` : `/sites/${siteId}`} className={textLink}>{ticket ? `Ticket #${ticket}` : "See the problem"}</Link></p>
              {attach && <ActionButton action={attach}><Link2 /> Tie this ticket to it</ActionButton>}
            </>
          ) : (
            <>
              <p className="min-w-0 flex-1 basis-60 text-fg-2">{report ? "The monitor hasn't seen it yet. Its own check opens the incident and tells the team." : "The monitor hasn't seen it yet. It checks every 5 minutes."}</p>
              {report && <ActionButton action={report} done="Queued. If it is still down, the incident opens in a minute."><Siren /> Open an incident</ActionButton>}
            </>
          )}
        </div>
      )}
      <Table head={["From", "Now", { label: "Time", className: "max-sm:hidden" }, { label: "Address", className: "max-sm:hidden" }]}>
        {[we, ...external.places].map((p, i) => (
          <tr key={`${p.name}${i}`}>
            <td className="wrap-anywhere">{p.name}{p.note && <p className="type-hint text-hint wrap-anywhere">{p.note}</p>}</td>
            <td><State state={p.state} /></td>
            <td className="num whitespace-nowrap max-sm:hidden">{p.ms === null ? "–" : p.ms < 1000 ? `${p.ms} ms` : `${(p.ms / 1000).toFixed(1)} s`}</td>
            <td className="num break-all max-sm:hidden">{p.ip ?? "–"}</td>
          </tr>
        ))}
      </Table>
      <p className="text-fg-2">{r.ips.length ? <>{r.host} points to <span className="num break-all">{r.ips.join(", ")}</span></> : `${r.host} has no address now.`}</p>
      {dns && (
        <section className="space-y-3">
          <h3 className="type-heading">DNS in other places</h3>
          <p className={spread!.tone === "warn" ? "text-warn-text" : "text-fg-2"}><Numbers>{[spread!.text, spread!.hint].filter(Boolean).join(". ")}</Numbers></p>
          <WhereTable dns={dns} reach={null} />
        </section>
      )}
      {(r.verdict === "up" || moving) && <Reply result={r} spreading={moving} />}
    </div>
  );
}

function Reply({ result, spreading }: { result: ReachAnswer["result"]; spreading: boolean }) {
  const [lang, setLang] = useState<Lang>("ar");
  const [done, setDone] = useState(false);
  const text = replyText(lang, result, spreading);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      toast.error("Your browser didn't allow copying. Select it and copy it yourself.");
    }
  };
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="type-heading">A reply for whoever told you</h3>
        <Segmented label="Language" value={lang} onChange={setLang} options={(Object.keys(LANGS) as Lang[]).map((value) => ({ value, label: LANGS[value] }))} />
      </div>
      <div dir={lang === "ar" ? "rtl" : "ltr"} lang={lang} className="max-h-72 overflow-y-auto whitespace-pre-wrap [unicode-bidi:plaintext] rounded-control border border-line bg-surface-2 p-3 text-start text-fg-2 wrap-anywhere">{text}</div>
      <Button onClick={copy}>{done ? <Check /> : <Copy />} {done ? "Copied" : "Copy the reply"}</Button>
    </section>
  );
}
