import { isQuiet } from "@/modules/monitoring/statuses";
import { ArrowRight, EyeOff, Plus } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { ackEventAction } from "@/core/events/actions";
import { listSiteEvents } from "@/core/events/inbox";
import { getOnboarding } from "@/core/sites/onboarding/service";
import { can } from "@/core/permissions/can";
import { localDay } from "@/core/validation";
import { dnsAnswer, dnsRows, expiryAnswer, missingAnswer, onlineAnswer, untilWords } from "@/modules/monitoring/answers";
import { currentDesign } from "@/modules/links/current";
import { linkPath } from "@/modules/links/constants";
import { getRedesign, type RedesignView } from "@/modules/links/redesign";
import { RedesignProgress } from "@/modules/links/ui/redesign-card";
import { listLinks } from "@/modules/links/service";
import { getSiteContent } from "@/modules/monitoring/content";
import { siteEventText } from "@/modules/monitoring/problem-text";
import { getSiteProviders } from "@/modules/monitoring/providers/service";
import { getSiteRenewals } from "@/modules/monitoring/renewals";
import { SiteProblems } from "@/modules/monitoring/ui/problems";
import { ticketsOfEvents } from "@/modules/tickets/auto";
import { ticketPath } from "@/modules/tickets/constants";
import { newTicketOptions, openRequests } from "@/modules/tickets/service";
import { NewTicketDialog } from "@/modules/tickets/ui/new-ticket";
import { OpenBadges } from "@/modules/tickets/ui/open-badges";
import { TicketStatusBadge } from "@/modules/tickets/ui/labels";
import { siteSpam } from "@/modules/vault/spam/service";
import { SiteSpamLine } from "@/modules/vault/ui/spam";
import { getWorkSummary } from "@/modules/worklog/service";
import { formatDate, formatSeconds } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Button, Card, Notice, Numbers, textLink } from "@/ui/kit";
import { QuestionCard } from "@/ui/question";
import { DaysLeft } from "@/ui/status";
import { Timeline } from "@/ui/timeline";
import { UptimeBar } from "@/ui/uptime";
import { loadOpenTickets } from "../../open-tickets";
import { accountsOf } from "./accounts-of";
import { LiveOnboarding, OnboardingCard } from "./onboarding-card";
import { loadSite, loadSummary } from "./load";
import { SiteCard } from "./site-card";
import { SiteWhere } from "./where";

type Loaded = Awaited<ReturnType<typeof loadSite>>;

export default async function SitePage({ params }: PageProps<"/sites/[id]">) {
  const loaded = await loadSite((await params).id);
  const { user, site } = loaded;
  const summary = await loadSummary(site.id);
  const resource = { siteId: site.id };
  const [onboarding, providers, work, requests, accounts, design, redesign, open, options] = await Promise.all([
    getOnboarding(user, site.id),
    summary && getSiteProviders(user, site.id),
    can(user, "worklog.read", resource) ? getWorkSummary(user, site.id) : null,
    can(user, "tickets.read", resource) ? openRequests(user, site.id) : null,
    accountsOf(user, site.id),
    can(user, "links.read", resource) ? listLinks(user, { siteId: site.id }).then(currentDesign) : undefined,
    can(user, "links.read", resource) ? getRedesign(user, site.id, { running: true }) : null,
    loadOpenTickets().then((all) => all?.[site.id]),
    can(user, "tickets.create", resource) && !site.archivedAt ? newTicketOptions(user) : null,
  ]);
  const badges = requests && (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <OpenBadges siteId={site.id} open={open} />
      {options && <NewTicketDialog options={options} siteId={site.id} trigger={<Button variant="secondary"><Plus /> New ticket</Button>} />}
    </div>
  );
  return (
    <>
    <LiveOnboarding siteId={site.id} />
    {onboarding && <div className="mb-4"><OnboardingCard siteId={site.id} view={onboarding} /></div>}
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[17rem_minmax(0,1fr)] xl:grid-cols-[19rem_minmax(0,1fr)]">
      <SiteCard {...loaded} providers={providers} work={work} accounts={accounts} design={design} />
      {summary && providers ? <Answers {...loaded} summary={summary} providers={providers} requests={requests} badges={badges} redesign={redesign} /> : (
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <Notice tone="warn">You don&apos;t see the checks of this site.</Notice>
          {redesign && <RunningRedesign redesign={redesign} tz={user.workspace.timezone} />}
          {requests && <OpenRequests siteId={site.id} requests={requests} badges={badges} />}
        </div>
      )}
    </div>
    </>
  );
}

type Requests = Awaited<ReturnType<typeof openRequests>>;

/** What people asked for on this site, and what waits. */
function OpenRequests({ siteId, requests: { open, onMe, waiting }, badges }: { siteId: string; requests: Requests; badges: ReactNode }) {
  return (
    <QuestionCard
      question="Open requests" href={`/sites/${siteId}/tickets`} more="Tickets" tone={onMe ? "warn" : open.length ? "neutral" : "ok"}
      answer={open.length ? `${open.length} open` : "Nothing is open"}
      hint={open.length > 0 && <Numbers>{[onMe && `${onMe} waiting on you`, waiting.length && `${waiting.length} waiting for an answer`].filter(Boolean).join(" · ") || "None is waiting on you"}</Numbers>}
    >
      {badges}
      {open.length > 0 && (
        <ul className="space-y-2">
          {[...open].sort((a, b) => Number(b.mine.turn) - Number(a.mine.turn)).slice(0, 3).map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2">
              <Link href={ticketPath(t.number)} className="flex min-w-0 items-baseline gap-2 rounded-control hover:underline"><span className="num type-hint text-hint">#{t.number}</span><span dir="auto" className="min-w-0 truncate text-fg-2">{t.title}</span></Link>
              <TicketStatusBadge status={t.status} waitingOn={t.waitingOn} onMe={t.mine.turn} />
            </li>
          ))}
        </ul>
      )}
    </QuestionCard>
  );
}

/** How far the redesign is, and what waits for someone. */
function RunningRedesign({ redesign: r, tz }: { redesign: RedesignView; tz: string }) {
  const waiting = [["waiting_design", "waiting for a design"], ["implemented", "to review"]].flatMap(([status, words]) => { const n = r.pages.filter((p) => p.status === status).length; return n ? [`${n} ${words}`] : []; });
  return (
    <QuestionCard question="How far is the redesign?" answer={`${r.live} of ${r.pages.length} pages live`} tone={r.pages.length > 0 && r.live === r.pages.length ? "ok" : "neutral"} href={`${linkPath(r.siteId)}#redesign`} more="Design & links" hint={<Numbers>{[r.title, ...waiting].join(" · ")}</Numbers>}>
      <RedesignProgress said redesign={r} today={localDay(new Date(), tz)} />
    </QuestionCard>
  );
}

async function Answers({ user, site, summary: s, providers, requests, redesign, badges }: Loaded & { badges: ReactNode; redesign: RedesignView | null; requests: Requests | null; summary: NonNullable<Awaited<ReturnType<typeof loadSummary>>>; providers: Awaited<ReturnType<typeof getSiteProviders>> }) {
  const [content, { dns }, events, tickets, spam] = await Promise.all([
    getSiteContent(user, site.id),
    getSiteRenewals(user, site.id),
    // A reminder says again what is on the list already.
    listSiteEvents(user, site, { except: ["monitoring.reminder"], limit: 3 }),
    requests ? ticketsOfEvents(user.workspace.id, s.problems.map((p) => p.id)) : {},
    siteSpam(user, site.id),
  ]);
  const tz = user.workspace.timezone;
  const tab = (name: string) => `/sites/${site.id}/${name}`;
  const [online, expiry, missing, records] = [onlineAnswer(s), expiryAnswer(s.dates), missingAnswer(content, s.problems, s.at), dnsAnswer(dnsRows(dns.normal, dns.seen), s.problems)];
  const known = (kind: "dns" | "email") => providers.items.find((p) => p.kind === kind)!.name;
  const number = (n: number | null | undefined, one: string) => n != null && `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;
  const join = (...parts: (string | false | null | undefined)[]) => <Numbers>{parts.filter(Boolean).join(" · ")}</Numbers>;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      {isQuiet(s.status) && s.problems.length > 0 && <p className="text-muted">This site isn&apos;t live, so nobody is alerted about its uptime, speed or content.</p>}
      <SiteProblems problems={s.problems} tickets={tickets} paused={isQuiet(s.status)} ack={ackEventAction} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <QuestionCard
          question="Is it online?" answer={online.text} tone={online.tone} href={tab("uptime")} more="Uptime"
          hint={join(s.online !== null && `${s.online}% online in 30 days`, s.loadMs !== null && `${formatSeconds(s.loadMs)} average load`) }
        >
          {/* Whole pixels for each day, or the bars look uneven. */}
          <UptimeBar days={s.days.slice(-60)} className="w-[179px] sm:w-[239px]" />
          <p className="type-hint text-hint">Last <span className="num">60</span> days</p>
        </QuestionCard>
        <QuestionCard
          question="What expires next?" answer={expiry.text} tone={expiry.tone} href={tab("renewals")} more="Renewals"
          hint={s.dates.length > 1 ? join(...s.dates.slice(1, 4).map((d) => `${d.label} ${untilWords(d.days)}`)) : s.dates.length ? "Nothing else has a date" : "The dates come with the first check"}
        >
          <div className="flex flex-wrap gap-2">
            {(["domain", "ssl", "hosting"] as const).flatMap((kind) => {
              const d = s.dates.find((x) => x.kind === kind);
              return d ? [<DaysLeft key={kind} days={d.days} name={d.label} />] : [];
            })}
          </div>
        </QuestionCard>
        <QuestionCard
          question="Anything missing?" answer={missing.text} tone={missing.tone} href={tab("content")} more="Content"
          hint={join(number(s.pages, "page"), site.hasWoocommerce && number(s.products, "product"), content.noindex && !content.noindex.hidden.length && "visible to Google")}
        >
          {!!content.noindex?.hidden.length && <div><Badge tone="bad" icon={EyeOff}>Hidden from Google</Badge></div>}
        </QuestionCard>
        <QuestionCard
          question="DNS & email" answer={records.text} tone={records.tone} href={`${tab("renewals")}#dns`} more="Renewals"
          hint={join(known("dns") && `DNS at ${known("dns")}`, known("email") && `email at ${known("email")}`)}
        >
          {spam && <SiteSpamLine spam={spam} href={tab("accounts")} tz={tz} />}
        </QuestionCard>
        {redesign && <div className="col-span-full grid"><RunningRedesign redesign={redesign} tz={tz} /></div>}
        {requests && <div className="col-span-full grid"><OpenRequests siteId={site.id} requests={requests} badges={badges} /></div>}
      </div>
      <SiteWhere user={user} site={site} />
      <Card title="Latest events" actions={<Link href={tab("history")} className={`${textLink} inline-flex items-center gap-1`}>History <ArrowRight size={14} aria-hidden className="rtl:rotate-180" /></Link>}>
        {events.length ? (
          <Timeline items={events.map((e) => {
            const plain = siteEventText(e);
            return { id: e.id, tone: e.tone, title: plain?.title ?? e.title, time: <RelativeTime date={e.at} exact={formatDate(e.at, tz)} />, children: plain?.text ?? e.lines[0] };
          })} />
        ) : <p className="text-muted">Nothing has happened yet. Problems and changes will show here.</p>}
      </Card>
    </div>
  );
}
