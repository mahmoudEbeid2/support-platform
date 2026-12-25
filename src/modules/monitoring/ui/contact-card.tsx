import { ArrowRight, Check, EyeOff } from "lucide-react";
import Link from "next/link";
import { runJobAction } from "@/core/jobs/actions";
import { ActionButton, FormDialog } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Field, LinkButton, Numbers, Select, textLink } from "@/ui/kit";
import { Question } from "@/ui/question";
import { acceptValueAction, ignoreValueAction, stopIgnoringAction } from "../contact/actions";
import { mismatchText } from "../contact/compare";
import { KIND_WORDS } from "../contact/kinds";
import type { ContactInfo } from "../contact/service";

const pages = (n: number) => `${n.toLocaleString("en")} page${n === 1 ? "" : "s"}`;

/** "Is the contact info the same on every page?" */
export function ContactCard({ siteId, info, timezone, canRun }: { siteId: string; info: ContactInfo; timezone: string; canRun: boolean }) {
  const { seen, set, off, canEdit, values, ignored } = info;
  const found = info.suggested ? Object.values(info.suggested).flat().length : 0;
  const wrong = seen?.mismatches ?? [];
  const state = off ? { answer: "Turned off", tone: "off" as const }
    : !set && found ? { answer: `We found ${found} value${found === 1 ? "" : "s"}, not confirmed yet`, tone: "warn" as const }
    : !set ? { answer: "We don't know the right values yet", tone: "off" as const }
    : !seen ? { answer: "Not checked yet", tone: "off" as const }
    : wrong.length ? { answer: `No, ${mismatchText(seen)}`, tone: "warn" as const }
    : { answer: `Yes, on ${pages(seen.read)}`, tone: "ok" as const };
  const settings = `/sites/${siteId}/settings#contact-info`;
  const show = set && !off;
  return (
    <section id="contact" className="scroll-mt-20 space-y-4 rounded-card border border-line bg-surface-1 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Question
          question="Is the contact info the same on every page?" answer={state.answer} tone={state.tone}
          hint={!show ? (off ? "It is turned off in the settings of this site." : found ? "Look at them and save the right ones. Then we compare every page with them." : "Write down the right phones, emails and address, and we compare every page with them.")
            : seen ? <>{seen.read < seen.total && `Read ${seen.read.toLocaleString("en")} of ${pages(seen.total)}. `}Read <RelativeTime date={seen.takenAt} exact={formatDate(seen.takenAt, timezone)} /></> : "The pages are read once a day, at night."}
        />
        <div className="flex flex-wrap gap-2">
          {show && canRun && <ActionButton action={runJobAction.bind(null, "monitoring.contacts", siteId)} done="Queued. It reads the pages slowly, so it takes a few minutes.">Check now</ActionButton>}
          {canEdit && <LinkButton href={settings} variant={show ? "ghost" : "primary"}>{set ? "Change the right values" : found ? "Look at them" : "Write them down"}</LinkButton>}
        </div>
      </div>
      {show && wrong.length > 0 && (
        <>
          <ul className="divide-y divide-line border-t border-line">
            {wrong.slice(0, 30).map((m) => {
              const id = `${m.kind}:${m.key}`;
              return (
                <li key={id} className="grid items-center gap-3 py-3 last:pb-0 md:grid-cols-[minmax(0,1fr)_auto]">
                  <div className="min-w-0 space-y-0.5">
                    <p className="type-label wrap-anywhere"><bdi>{m.value}</bdi></p>
                    <p className="type-hint wrap-anywhere text-muted">A different {KIND_WORDS[m.kind].one} on <Numbers>{pages(m.pages)}</Numbers>. Expected <bdi>{m.expected}</bdi></p>
                  </div>
                  {canEdit && (
                    <div className="flex flex-wrap gap-2">
                      <ActionButton action={ignoreValueAction.bind(null, siteId, id)}><EyeOff /> Ignore</ActionButton>
                      <FormDialog label="Update the profile" icon={<Check />} title="Is this the right value?" description={m.value} action={acceptValueAction.bind(null, siteId, id)} submit="Update">
                        {m.kind === "address" ? <p className="text-fg-2">It takes the place of the address that is written down now.</p> : (
                          <Field label="What happens to the values we have">
                            <Select name="replace" defaultValue={m.expected}><option value="">Keep them all, and add this one</option>{values[m.kind].map((v) => <option key={v} value={v}>Replace {v}</option>)}</Select>
                          </Field>
                        )}
                      </FormDialog>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {info.pagesHref && <p><Link href={info.pagesHref} className={`${textLink} inline-flex items-center gap-1`}>See the {pages(seen!.wrongPages)} <ArrowRight size={14} aria-hidden className="rtl:rotate-180" /></Link></p>}
        </>
      )}
      {show && ignored.length > 0 && (
        <details className="type-hint">
          <summary className="cursor-pointer text-muted"><span className="num">{ignored.length}</span> ignored value{ignored.length === 1 ? "" : "s"}</summary>
          <ul className="mt-2 space-y-2">{ignored.map((v) => <li key={v.id} className="flex flex-wrap items-center gap-3"><bdi className="wrap-anywhere">{v.value}</bdi>{canEdit && <ActionButton variant="ghost" action={stopIgnoringAction.bind(null, siteId, v.id)}>Stop ignoring</ActionButton>}</li>)}</ul>
        </details>
      )}
    </section>
  );
}
