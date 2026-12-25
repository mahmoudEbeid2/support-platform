import { CircleCheck, CircleX, Eye, EyeOff, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { acceptChangeAction } from "@/modules/monitoring/actions";
import { missingAnswer } from "@/modules/monitoring/answers";
import type { getSiteContent } from "@/modules/monitoring/content";
import type { OpenProblem } from "@/modules/monitoring/open-problems";
import { ActionButton } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Card, Notice, Numbers, Table, textLink } from "@/ui/kit";
import { Question, type AnswerTone } from "@/ui/question";

const NOT_YET = "Not checked yet. It runs once an hour, while the homepage answers.";
const number = (n: number) => n.toLocaleString("en");

const Fact = ({ question, answer, tone, children }: { question: string; answer: string; tone: AnswerTone; children?: ReactNode }) => (
  <section className="space-y-2 rounded-card border border-line bg-surface-1 p-4"><Question question={question} answer={answer} tone={tone} /><div className="type-hint space-y-1 text-muted">{children}</div></section>
);

export function SiteContent({ siteId, data, problems, at, timezone, canAccept, contact }: {
  siteId: string;
  data: Awaited<ReturnType<typeof getSiteContent>>;
  problems: OpenProblem[];
  /** When this was read. */
  at: Date;
  timezone: string;
  canAccept: boolean;
  /** The contact info card. */
  contact: ReactNode;
}) {
  const { sitemap, woo, noindex } = data;
  const { seen } = sitemap;
  const time = (d: Date) => <RelativeTime date={d} exact={formatDate(d, timezone)} />;
  const accept = (kind: "sitemap" | "woo", confirm: string) => (
    <ActionButton action={acceptChangeAction.bind(null, siteId, kind)} done="Accepted. This is the normal state now." confirm={confirm}>It was intentional</ActionButton>
  );
  const answer = missingAnswer(data, problems, at);
  const dropped = woo?.categories.filter((c) => c.dropped) ?? [];
  const count = (n: number | null) => (n === null ? "–" : <span className="num">{number(n)}</span>);
  return (
    <div className="grid grid-cols-1 gap-4">
      <Question question="Did anything disappear?" answer={answer.text} tone={answer.tone} />
      <section id="sitemap" className="scroll-mt-20">
        <Card
          title="Missing pages"
          hint={seen && seen.missingCount > 0 ? <>Pages that don&apos;t open any more{sitemap.missingSince && <>. The first one went missing {time(sitemap.missingSince)}</>}</> : "Pages of the sitemap that don't open any more"}
          actions={sitemap.changed && canAccept && accept("sitemap", "Were these pages removed on purpose? The pages in the sitemap now become the normal ones, and the listed ones that are not found are ignored.")}
        >
          <div className="space-y-4">
            {sitemap.broken && <Notice tone="error" title="The sitemap is broken">{sitemap.broken}</Notice>}
            {seen && seen.missing.length > 0 ? (
              <>
                <Table head={["Page", "Answer", { label: "Still in the sitemap", className: "max-sm:hidden" }]}>
                  {seen.missing.map((m) => (
                    <tr key={m.url}>
                      <td className="num break-all"><a href={m.url} target="_blank" rel="noreferrer" className={textLink}>{m.url}</a></td>
                      <td>{m.status ? <Badge tone="bad" icon={CircleX}><span className="num">{m.status}</span></Badge> : <span className="text-muted">Not asked</span>}</td>
                      <td className="text-fg-2 max-sm:hidden">{m.listed ? "Yes" : "No"}</td>
                    </tr>
                  ))}
                </Table>
                {seen.missingCount > seen.missing.length && <p className="type-hint text-hint">Showing {count(seen.missing.length)} of {count(seen.missingCount)}.</p>}
              </>
            ) : seen ? <p className="flex items-center gap-2 text-muted"><CircleCheck size={16} aria-hidden className="text-ok" /> No page is missing.</p>
              : !sitemap.broken && <p className="text-muted">{NOT_YET} {!sitemap.url && "No sitemap was found so far. You can enter its address under Edit details, in the menu at the top."}</p>}
          </div>
        </Card>
      </section>
      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Fact question="Pages watched" answer={seen ? number(seen.count) : "Not checked yet"} tone={seen ? "neutral" : "off"}>
          {sitemap.url ? <p><a href={sitemap.url} target="_blank" rel="noreferrer" className={`${textLink} break-all`}>{sitemap.url}</a></p> : !seen && <p>No sitemap yet</p>}
          {seen && <p>Read {time(seen.takenAt)}</p>}
        </Fact>
        {woo && (
          <Fact question="Products" answer={woo.seen?.total != null ? number(woo.seen.total) : woo.seen ? "Can't be read" : "Not checked yet"} tone={woo.seen?.total != null ? "neutral" : woo.seen ? "warn" : "off"}>
            {woo.categories.length > 0 && (
              <p><Numbers>{`${woo.categories.length} categor${woo.categories.length === 1 ? "y" : "ies"}, ${dropped.length ? `${dropped.length} lost products: ${dropped.map((c) => c.name).join(", ")}` : "all normal"}`}</Numbers></p>
            )}
            {woo.seen && <p>Read {time(woo.seen.takenAt)}</p>}
          </Fact>
        )}
        <Fact question="Visible to Google" answer={!noindex ? "Not checked yet" : noindex.hidden.length ? "No" : "Yes"} tone={!noindex ? "off" : noindex.hidden.length ? "bad" : "ok"}>
          {noindex && (
            <>
              <p className="flex items-start gap-1.5">{noindex.hidden.length ? <><EyeOff size={14} aria-hidden className="mt-px shrink-0" /> <span>We found: {noindex.hidden.join(", and ")}</span></> : <><Eye size={14} aria-hidden className="mt-px shrink-0" /> Nothing tells Google to stay away</>}</p>
              <p>Read {time(noindex.takenAt)}</p>
            </>
          )}
        </Fact>
      </div>
      {contact}
      {woo && (
        <section id="woo" className="scroll-mt-20">
          <Card
            title="Products in each category"
            hint={woo.baselineAt ? <>Next to how many are normal, since <span className="num">{formatDate(woo.baselineAt, timezone, false)}</span></> : "Next to how many are normal"}
            actions={woo.changed && canAccept && accept("woo", "Were these products removed on purpose? The current counts become the normal ones.")}
          >
            <div className="space-y-4">
              {woo.seen && !woo.seen.available && <Notice tone="warn" title="The product list can't be read">{`The shop's Store API doesn't answer us (${woo.seen.reason}).${woo.categories.length ? " These are the last numbers we saw." : ""}`}</Notice>}
              {woo.categories.length > 0 ? (
                <Table head={["Category", "Normal", "Now"]}>
                  {woo.categories.map((c) => (
                    <tr key={c.id}>
                      <td>{c.name}</td>
                      <td>{count(c.normal)}</td>
                      <td>{c.dropped ? <Badge tone="bad" icon={TriangleAlert}>{c.now === null ? "Gone or empty" : <><span className="num">{number(c.now)}</span>{c.normal !== null && <span className="num">(−{number(c.normal - c.now)})</span>}</>}</Badge> : count(c.now)}</td>
                    </tr>
                  ))}
                </Table>
              ) : <p className="text-muted">{woo.seen ? "No category was found." : NOT_YET}</p>}
            </div>
          </Card>
        </section>
      )}
    </div>
  );
}
