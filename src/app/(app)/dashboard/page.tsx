import { Activity, CalendarClock, FileText, Gauge, Globe, Plus } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { ackEventAction } from "@/core/events/actions";
import { can, canEverywhere } from "@/core/permissions/can";
import { assignableUsers } from "@/core/sites/service";
import { getDashboard, listAssignments, slowest } from "@/modules/monitoring/dashboard";
import { Problems } from "@/modules/monitoring/ui/problems";
import { SitesTable } from "@/modules/monitoring/ui/sites-table";
import { BarChart, KpiCard, Ring, ShareBar } from "@/ui/charts";
import { formatSeconds } from "@/ui/format";
import { CountUp, HealthOrb } from "@/ui/health";
import { Card, Empty, LinkButton, PageHeader } from "@/ui/kit";
import { LiveRefresh } from "@/ui/live-refresh";
import { Sparkline } from "@/ui/sparkline";

export const metadata: Metadata = { title: "Dashboard" };

const clock = (slot: number) => `${String(Math.floor(slot / 2)).padStart(2, "0")}:${slot % 2 ? "30" : "00"}`;
const extremes = (values: (number | null)[], format: (n: number) => string) => {
  const known = values.filter((v) => v !== null);
  return { values, lowest: known.length ? format(Math.min(...known)) : "", highest: known.length ? format(Math.max(...known)) : "" };
};
const unknown = (hint: string, n: number) => (n ? `${hint}. ${n} not known yet` : hint);

export default async function DashboardPage() {
  const user = await requirePage("monitoring.read");
  const [data, clients, people, assigned] = await Promise.all([
    getDashboard(user),
    can(user, "core.clients.read") ? listClients(user) : [],
    canEverywhere(user, "core.sites.write") ? assignableUsers(user) : [],
    listAssignments(user),
  ]);
  const { health, load, online, problems, checks, kpis, glance } = data;
  if (!data.sites.length) {
    return (
      <>
        <PageHeader title="Dashboard" />
        <Empty icon={Globe} action={canEverywhere(user, "core.sites.write") && <LinkButton href="/sites/new"><Plus /> Add site</LinkButton>}>There are no sites to watch yet.</Empty>
      </>
    );
  }
  const top = Math.max(...load.today.map((v) => v ?? 0));
  const seconds = (ms: number) => formatSeconds(ms);
  const ofSites = `${glance.total} site${glance.total === 1 ? "" : "s"}`;
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="type-title">Dashboard</h1>
        <LiveRefresh at={data.at.toISOString()} />
      </header>

      <div className="grid items-start gap-4 xl:grid-cols-[18rem_minmax(0,1fr)]">
        <div className="grid items-start gap-4 md:max-xl:grid-cols-2">
          <Card title="Overall health" hint="Drops when a site is down, a warning is open or something is about to expire">
            <HealthOrb {...health} />
          </Card>
          <Card className="space-y-4">
            <Mini label="Average load time" hint="Last 24 hours" value={load.average === null ? "–" : <><CountUp value={load.average / 1000} decimals={2} /><span className="type-body"> sec</span></>}>
              <Sparkline {...extremes(load.line, seconds)} category="speed" range="Last 24 hours" />
            </Mini>
            <Mini label="Online" hint="Last 30 days" value={online.percent === null ? "–" : <><CountUp value={online.percent} decimals={online.percent === 100 ? 0 : 2} />%</>}>
              <Sparkline {...extremes(online.line, (n) => `${n}%`)} category="uptime" range="Last 30 days, one point per day" />
            </Mini>
            <Mini label="Problems open now" hint="Line: last 7 days" value={<CountUp value={problems.open.length} />}>
              <Sparkline {...extremes(problems.line, String)} category="uptime" range="Last 7 days" />
            </Mini>
          </Card>
          <Card title="Checks passing today" hint="Sites without a problem, of those checked in the last day" className="md:max-xl:col-span-2">
            <div className="grid gap-4 md:max-xl:grid-cols-2">
              <ShareBar label="Site online" hint="The homepage answers" value={checks.online.passing} total={checks.online.total} category="uptime" />
              <ShareBar label="Domain & SSL" hint="Registered, locked and valid" value={checks.domain.passing} total={checks.domain.total} category="renewals" />
              <ShareBar label="Pages & products" hint="Nothing missing or hidden from Google" value={checks.content.passing} total={checks.content.total} category="content" />
              <ShareBar label="DNS records" hint="Same as the normal ones" value={checks.dns.passing} total={checks.dns.total} category="renewals-light" />
            </div>
          </Card>
        </div>

        <div className="grid min-w-0 gap-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Checks run today" icon={Activity} category="uptime" hint={`Since midnight, on ${ofSites}`}
              bars={{ values: kpis.checksToday.hours, caption: "Per hour, today", alt: `Checks per hour today, ${kpis.checksToday.total} in total` }}
            >
              <CountUp value={kpis.checksToday.total} />
            </KpiCard>
            <KpiCard
              label="Slow sites" icon={Gauge} category="speed" hint={`Took more than ${kpis.slow.limit} sec, 3 times in a row`}
              bars={{ values: kpis.slow.hours, caption: "Slow answers per hour, today", alt: `Slow answers per hour today, ${kpis.slow.hours.reduce((a, b) => a + b, 0)} in total` }}
            >
              <CountUp value={kpis.slow.sites} />
            </KpiCard>
            <KpiCard
              label="Expiring this month" icon={CalendarClock} category="renewals"
              hint={kpis.expiring.expired ? `Next 30 days. ${kpis.expiring.expired} more already expired` : "Domains, SSL and renewals, next 30 days"}
              bars={{ values: kpis.expiring.days, caption: "Per day, next 30 days", alt: `Expiry dates per day for the next 30 days, ${kpis.expiring.total} in total` }}
            >
              <CountUp value={kpis.expiring.total} />
            </KpiCard>
            <KpiCard
              label="Pages watched" icon={FileText} category="content" hint={kpis.pages.missing ? `${kpis.pages.missing.toLocaleString("en")} missing now` : "None missing now"}
              bars={{ values: kpis.pages.sites, caption: "Per site, largest first", alt: `Pages on each site, the largest has ${(kpis.pages.sites[0] ?? 0).toLocaleString("en")}` }}
            >
              <CountUp value={kpis.pages.total} />
            </KpiCard>
          </div>
          <div className="grid gap-4 min-[1400px]:grid-cols-2">
            <BarChart
              title="How fast sites loaded today" hint="Average load time of all sites, every 30 minutes" category="speed"
              empty="Nothing was measured today yet." format={seconds} highlight={slowest(load.today)}
              alt={`Average load time every 30 minutes today. The slowest was ${seconds(top)} at ${clock(load.today.indexOf(top))}`}
              bars={load.today.map((value, i) => ({ label: clock(i), value }))}
            />
            <Card title="Sites at a glance" hint={`Out of ${ofSites}`}>
              <div className="grid grid-cols-3 gap-4 max-sm:grid-cols-1">
                <Ring value={glance.working} total={glance.total} label="Working now" hint="Answered the last check" category="uptime" />
                <Ring value={glance.ssl} total={glance.total} label="SSL certificate OK" hint={unknown("More than 7 days left", glance.sslUnknown)} category="renewals-light" />
                <Ring value={glance.domain} total={glance.total} label="Domain not expiring soon" hint={unknown("More than 30 days left", glance.domainUnknown)} category="renewals" />
              </div>
            </Card>
          </div>
          <Problems problems={problems.open} opensSites={can(user, "core.sites.read")} ack={ackEventAction} />
        </div>
      </div>

      <SitesTable
        sites={data.sites.map((s) => ({ ...s, userIds: assigned.filter((a) => a.siteId === s.id).map((a) => a.userId) }))}
        dates={data.dates}
        clients={clients.map((c) => ({ value: c.id, label: c.name }))}
        people={people.map((p) => ({ value: p.id, label: p.name || p.email }))}
        opensSites={can(user, "core.sites.read")}
      />
    </div>
  );
}

const Mini = ({ label, hint, value, children }: { label: string; hint: string; value: React.ReactNode; children: React.ReactNode }) => (
  <div className="flex items-center justify-between gap-3">
    <div className="min-w-0">
      <h2 className="type-label text-muted">{label}</h2>
      <p className="type-number whitespace-nowrap">{value}</p>
      <p className="type-hint text-hint">{hint}</p>
    </div>
    {children}
  </div>
);
