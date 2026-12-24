import { Activity, CalendarClock, FileText, Gauge, Plus, Settings, Users } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { requireUser } from "@/core/auth/session";
import { BarChart, CATEGORIES, categoryColor, Histogram, KpiCard, Ring } from "@/ui/charts";
import { CountUp, HealthOrb, RelativeTime } from "@/ui/health";
import { formatDate, formatSeconds } from "@/ui/format";
import { Badge, Button, Card, Details, Empty, Field, Input, Notice, PageHeader, Select, Skeleton, Switch, Table, Textarea, textLink } from "@/ui/kit";
import { Question, QuestionCard } from "@/ui/question";
import { UptimeBar, UptimeLegend, type DayStatus } from "@/ui/uptime";
import { Sparkline } from "@/ui/sparkline";
import { DaysLeft, ProblemCard, StatusBadge, STATUSES, type Status } from "@/ui/status";
import { ChipsDemo, DialogDemo, MenuDemo, SelectDemo, TabsDemo, ToastDemo, TooltipDemo } from "./demos";

export const metadata: Metadata = { title: "Design system" };

const NEUTRALS: [string, string][] = [
  ["--bg", "Page background"], ["--surface-1", "Cards"], ["--surface-2", "Inputs, menus, raised elements"], ["--surface-3", "Hover, selected rows"],
  ["--border", "Default border"], ["--border-strong", "Inputs, strong dividers"],
];
const TEXTS: [string, string][] = [
  ["--text", "Main text"], ["--text-2", "Body and supporting text"], ["--text-muted", "Labels and captions"], ["--text-hint", "Hints under numbers"],
];
const STATUS: [string, string][] = [["ok", "Up, passing, success"], ["warn", "Slow, blocked, expiring soon"], ["bad", "Down, expired, failed"], ["off", "Paused, unknown, disabled"]];
const CATS: Record<(typeof CATEGORIES)[number], string> = {
  uptime: "Uptime and checks", speed: "Load time", renewals: "Domains, SSL, renewals. Also the brand color", content: "Pages and products",
};
const TYPES: [string, string, string][] = [
  ["Display", "type-display", "94"], ["Title", "type-title", "Renewals"], ["Heading", "type-heading", "Problems that need you"],
  ["Label", "type-label", "Average load time"], ["Body", "type-body", "The homepage answered with an error, so we checked it 3 times."],
  ["Hint", "type-hint", "Drops when a site is down"], ["Number", "type-number", "14,208"],
];

// Made up, but the same on every load.
const wave = (n: number, seed: number) => Array.from({ length: n }, (_, i) => 50 + 30 * Math.sin((i + seed) / 3) + ((i * 37 + seed * 13) % 19));
const load = wave(48, 5).map((v, i) => Math.round(v * 6 + (i >= 28 && i <= 31 ? 900 - (i - 29) ** 2 * 60 : 0)));
const slowest = [28, 29, 30, 31];
const clock = (i: number) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`;
const dayStatus = (i: number): DayStatus => (i < 6 ? "off" : i === 40 ? "bad" : i === 41 || i === 73 ? "warn" : "ok");

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-4">
    <h2 className="type-title">{title}</h2>
    {children}
  </section>
);
const Row = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center gap-3">{children}</div>;
const Swatch = ({ token, use }: { token: string; use: string }) => (
  <div className="flex items-center gap-3">
    <span aria-hidden className="size-10 shrink-0 rounded-control border border-line-strong" style={{ background: `var(${token})` }} />
    <span><span className="num block">{token}</span><span className="type-hint text-hint">{use}</span></span>
  </div>
);
const Tint = ({ name, use }: { name: string; use: string }) => (
  <div className="space-y-2">
    <Swatch token={`--${name}`} use={use} />
    <p className="rounded-control border px-3 py-2" style={{ background: `var(--${name}-bg)`, borderColor: `var(--${name}-border)`, color: `var(--${name}-text)` }}>Text on its tint</p>
  </div>
);

/** Not in the menu. Everyone except owners gets a 404. */
export default async function DesignPage() {
  const user = await requireUser();
  if (!user.isOwner) notFound();
  const tz = user.workspace.timezone;
  // eslint-disable-next-line react-hooks/purity -- rendered on the server for each request
  const ago = (min: number) => new Date(Date.now() - min * 60_000);
  return (
    <div className="space-y-12">
      <PageHeader title="Design system" sub="Every token, type style and component in one place. All numbers here are examples." />

      <Group title="Colors">
        <Card title="Neutrals"><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{NEUTRALS.map(([t, u]) => <Swatch key={t} token={t} use={u} />)}</div></Card>
        <Card title="Text"><div className="space-y-2">{TEXTS.map(([t, u]) => <p key={t} style={{ color: `var(${t})` }}><span className="num">{t}</span> · {u}</p>)}</div></Card>
        <Card title="Status" hint="Is it working? Never for decoration."><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{STATUS.map(([t, u]) => <Tint key={t} name={t} use={u} />)}</div></Card>
        <Card title="Category" hint="Which part of the system? Only for charts and KPI icons."><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{CATEGORIES.map((c) => <Tint key={c} name={`cat-${c}`} use={CATS[c]} />)}<Swatch token="--cat-renewals-light" use="SSL, next to a Domain ring" /></div></Card>
      </Group>

      <Group title="Type">
        <Card>
          <div className="space-y-4">
            {TYPES.map(([name, style, text]) => (
              <div key={name} className="grid items-baseline gap-x-6 sm:grid-cols-[6rem_1fr]"><span className="type-hint text-hint">{name}</span><span className={style}>{text}</span></div>
            ))}
            <p className="text-fg-2">Numbers inside text use the mono font: <span className="num">0.41 sec</span>, <span className="num">185.0.2.17</span>. Turkish letters: ğ ı İ ş ç ö ü.</p>
          </div>
        </Card>
        <Card title="Shape" hint="Spacing: 4, 8, 12, 16, 24, 32.">
          <Row>
            <span className="rounded-control border border-line-strong bg-surface-2 px-4 py-3">Control, 8</span>
            <span className="rounded-card border border-line-strong bg-surface-2 px-4 py-3">Card, 14</span>
            <span className="rounded-full border border-line-strong bg-surface-2 px-4 py-3">Pill, full</span>
            {[1, 2, 3, 4, 6, 8].map((s) => <span key={s} aria-hidden className="bg-line-strong" style={{ width: `calc(var(--spacing) * ${s})`, height: `calc(var(--spacing) * ${s})` }} />)}
          </Row>
        </Card>
      </Group>

      <Group title="Buttons and forms">
        <Card title="Buttons" hint="At most one primary per view. Danger always asks first.">
          <div className="space-y-4">
            <Row><Button><Plus /> Primary</Button><Button variant="secondary">Secondary</Button><Button variant="ghost">Ghost</Button><DialogDemo kind="danger" /><Button variant="secondary" size="icon" aria-label="Settings"><Settings /></Button></Row>
            <Row><Button disabled>Saving…</Button><Button variant="secondary" disabled>Disabled</Button><a className={textLink} href="#colors">Text link</a></Row>
          </div>
        </Card>
        <Card title="Form controls">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" hint="Shown in the lists."><Input placeholder="e.g. Example shop" /></Field>
            <Field label="Email"><Input type="email" defaultValue="not an email" aria-invalid /></Field>
            <Field label="Platform"><Select defaultValue="WordPress"><option>WordPress</option><option>Shopify</option></Select></Field>
            <Field label="Disabled"><Input disabled value="Can't be changed" /></Field>
            <Field label="Notes" className="sm:col-span-2"><Textarea rows={3} /></Field>
            <label className="flex items-center gap-3"><Switch defaultChecked /> On</label>
            <label className="flex items-center gap-3"><Switch /> Off</label>
          </div>
        </Card>
      </Group>

      <Group title="Status">
        <Card title="Status badges" hint="Always an icon, a word and a color.">
          <Row>{(Object.keys(STATUSES) as Status[]).map((s) => <StatusBadge key={s} status={s} detail={s === "down" ? "12 min" : undefined} />)}</Row>
        </Card>
        <Card title="Days left" hint="7 days or less is red, 30 or less is yellow.">
          <Row>{[120, 30, 7, 1, 0, -4].map((d) => <DaysLeft key={d} days={d} />)}</Row>
        </Card>
        <Card title="Other badges"><Row><Badge>Owner</Badge><Badge>auto</Badge><Badge icon={Users}>Client</Badge></Row></Card>
        <div className="grid gap-4 lg:grid-cols-2">
          <ProblemCard tone="bad" title="Site is down · 12 min" site="shop.example.com" action={<Button variant="secondary">Open</Button>}>The homepage answers with error 500. We checked it 3 times and told the team.</ProblemCard>
          <ProblemCard tone="warn" title="Domain expires in 5 days" site="example.com">Renew it at the registrar before 29 Dec, or the site and its email stop.</ProblemCard>
        </div>
        <div className="space-y-2"><Notice tone="ok">Your changes were saved.</Notice><Notice tone="warn">The last lookup failed. The data below is from yesterday.</Notice><Notice tone="error" title="We couldn&apos;t save this">The site didn&apos;t answer within 10 seconds. Check the address and try again.</Notice></div>
      </Group>

      <Group title="Numbers and charts">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard label="Checks run today" icon={Activity} category="uptime" hint="Every 5 minutes, on every site" bars={{ values: wave(24, 1), alt: "Checks per hour, steady through the day", caption: "Per hour, today" }}><CountUp value={14208} /></KpiCard>
          <KpiCard label="Slow sites" icon={Gauge} category="speed" hint="Took more than 5 sec, 3 times in a row" bars={{ values: wave(24, 7), alt: "Slow sites per hour, most in the afternoon", caption: "Slow answers per hour, today" }}><CountUp value={3} /></KpiCard>
          <KpiCard label="Expiring this month" icon={CalendarClock} category="renewals" hint="Domains, SSL certificates and renewals" bars={{ values: wave(24, 12), alt: "Expiry dates per day, spread over the month", caption: "Per day, next 30 days" }}><CountUp value={6} /></KpiCard>
          <KpiCard label="Pages watched" icon={FileText} category="content" hint="12 missing since yesterday" bars={{ values: wave(24, 20), alt: "Pages on each site, the largest first", caption: "Per site, largest first" }}><CountUp value={8431} /></KpiCard>
        </div>
        <div className="grid items-start gap-4 lg:grid-cols-[18rem_1fr]">
          <Card title="Overall health" hint="Drops when a site is down, a warning is open or something is about to expire">
            <HealthOrb score={94} breakdown={[{ points: 4, reason: "1 critical problem", detail: "Site down" }, { points: 1.5, reason: "3 warnings", detail: "Email records changed, Loads slowly (2)" }]} />
          </Card>
          <BarChart
            title="How fast sites loaded today" hint="Average load time of all sites, every 30 minutes" category="speed" empty="Nothing was measured today yet." format={formatSeconds} highlight={slowest}
            alt={`Load time was lowest at night and highest at 14:30, with ${formatSeconds(Math.max(...load))}`}
            bars={load.map((value, i) => ({ label: clock(i), value: i > 44 ? null : value }))}
          />
        </div>
        <Card title="Health score colors" hint="90 or more is green, 70 to 89 is yellow, less is red. Hover, focus or tap a score to see what lowered it.">
          <div className="grid gap-4 sm:grid-cols-3">
            <HealthOrb score={100} breakdown={[]} />
            <HealthOrb score={82} breakdown={[{ points: 16, reason: "4 critical problems", detail: "Site down (3), Domain expired 2 days ago" }, { points: 1.5, reason: "3 warnings", detail: "Pages are missing (3)" }]} />
            <HealthOrb score={58} breakdown={[{ points: 40, reason: "10 critical problems", detail: "Site down (10)" }, { points: 1.5, reason: "3 warnings", detail: "Loads slowly (3)" }]} />
          </div>
        </Card>
        <Card title="Sites at a glance" hint="Out of 100 sites">
          <div className="grid gap-6 sm:grid-cols-3">
            <Ring value={97} total={100} label="Working now" hint="Answered the last check" category="uptime" />
            <Ring value={99} total={100} label="SSL certificate OK" hint="Valid, and not expiring soon" category="renewals-light" />
            <Ring value={88} total={100} label="Domain not expiring soon" hint="More than 30 days left" category="renewals" />
          </div>
        </Card>
        <Card title="Small charts">
          <div className="space-y-4">
            <UptimeBar days={Array.from({ length: 90 }, (_, i) => ({ date: formatDate(ago((89 - i) * 1440), tz, false), status: dayStatus(i) }))} />
            <UptimeLegend />
            <div className="flex flex-wrap items-center gap-6">
              <Sparkline values={wave(24, 3)} category="speed" range="Last 24 hours" lowest="0.31 sec" highest="1.20 sec" />
              <Sparkline values={[null, 4]} category="uptime" range="Last 30 days" lowest="" highest="" />
            </div>
            <div className="flex flex-wrap gap-6">
              {CATEGORIES.map((c) => <div key={c} className="w-32 space-y-2"><p className="type-hint" style={categoryColor(c)}>{c}</p><Histogram values={wave(24, c.length)} category={c} alt={`Example histogram in the ${c} color`} /></div>)}
            </div>
          </div>
        </Card>
      </Group>

      <Group title="Data">
        <Table head={["Site", "Status", "Average load time", "Domain", "Last check"]}>
          {([["Example shop", "down", null, 5, 1], ["Example blog", "slow", 5320, 24, 4], ["Example company", "working", 410, 310, 190]] as const).map(([name, status, ms, left, min]) => (
            <tr key={name}>
              <td className="font-medium">{name}</td>
              <td><StatusBadge status={status} detail={status === "down" ? "12 min" : undefined} /></td>
              <td className="num">{formatSeconds(ms)}</td>
              <td><DaysLeft days={left} /></td>
              <td><RelativeTime date={ago(min)} exact={formatDate(ago(min), tz)} /></td>
            </tr>
          ))}
        </Table>
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Details"><Details items={[["Registrar", "Example Registrar"], ["Visible to Google", "Yes"], ["Notes", null]]} /></Card>
          <Card title="Loading"><div className="space-y-2" role="status" aria-label="Loading"><Skeleton className="h-5 w-40" /><Skeleton className="h-4" /><Skeleton className="h-4 w-2/3" /></div></Card>
        </div>
        <Empty action={<Button variant="secondary"><Plus /> Add site</Button>}>There are no sites yet.</Empty>
      </Group>

      <Group title="Questions">
        <Question question="Is it online?" answer="Down for 25 min · 99.71% online in the last 30 days" tone="bad" hint="Every tab of a site starts with one." />
        <div className="grid gap-4 lg:grid-cols-2">
          <QuestionCard question="What expires next?" answer="Domain in 24 days" tone="warn" hint="SSL in 60 days" href="#colors" more="Renewals" />
          <QuestionCard question="Anything missing?" answer="Nothing missing" tone="ok" hint="442 pages" href="#colors" more="Content" />
        </div>
      </Group>

      <Group title="Interactive">
        <Card title="Overlays"><Row><DialogDemo kind="form" /><DialogDemo kind="sheet" /><MenuDemo /><TooltipDemo /></Row></Card>
        <Card title="Toasts"><ToastDemo /></Card>
        <Card title="Select" hint="The search (Ctrl+K or ⌘K) is in the top bar of every page."><SelectDemo /></Card>
        <Card title="Filter chips"><ChipsDemo /></Card>
        <Card title="Tabs"><TabsDemo /></Card>
      </Group>
    </div>
  );
}
