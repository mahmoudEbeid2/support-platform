import { CalendarDays, CircleCheck, CircleX, Plus, RefreshCw, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { runJobAction } from "@/core/jobs/actions";
import { acceptChangeAction, saveManualExpiryAction } from "@/modules/monitoring/actions";
import { dnsAnswer, dnsRows, expiryAnswer } from "@/modules/monitoring/answers";
import { isBadStatus } from "@/modules/monitoring/domain/parse";
import { renewsItself, type ExpiryDate } from "@/modules/monitoring/next-expiry";
import type { OpenProblem } from "@/modules/monitoring/open-problems";
import type { getSiteRenewals } from "@/modules/monitoring/renewals";
import { ActionButton, FormDialog } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Card, Details, Field, Input, LinkButton, Notice, Numbers, Table, textLink } from "@/ui/kit";
import { Question } from "@/ui/question";
import { DaysLeft } from "@/ui/status";
import { Company } from "./bought-at";
import { RENEWAL_LABELS, SOURCE_LABELS } from "./labels";
import { EditPay, EditProvider, ProviderValue, Sourced, type Providers } from "./site-providers";

/** One value per line. The ones in `marked` are what changed. */
const Cell = ({ list, marked, note }: { list: string[] | null; marked?: (v: string) => boolean; note?: string }) =>
  list === null ? "–" : list.length === 0 ? <span className="text-muted">None</span> : (
    <ul className="space-y-1">
      {list.map((v) => (
        <li key={v} className="num break-all">
          {marked?.(v) ? <mark className="relative inline-block rounded-control border border-warn-border bg-warn-bg px-1.5 py-0.5 text-warn-text">{v}<span className="sr-only"> ({note})</span></mark> : v}
        </li>
      ))}
    </ul>
  );

const Editable = ({ edit, children }: { edit: ReactNode; children: ReactNode }) => <span className="flex items-start justify-between gap-2"><span className="min-w-0">{children}</span>{edit}</span>;

export function SiteRenewals({ siteId, host, data, dates, problems, providers, timezone, email, can }: {
  siteId: string;
  /** The address we open. */
  host: string;
  data: Awaited<ReturnType<typeof getSiteRenewals>>;
  /** The nearest first. */
  dates: ExpiryDate[];
  problems: OpenProblem[];
  providers: Providers;
  timezone: string;
  /** Whether its emails arrive, in one line. */
  email?: ReactNode;
  can: { manage: boolean; run: boolean; accept: boolean };
}) {
  const { domain, expiry, ssl, dns } = data;
  const date = (d: Date | null | undefined, withTime = false) => d && <span className="num">{formatDate(d, timezone, withTime)}</span>;
  const provider = (kind: Providers["items"][number]["kind"]) => providers.items.find((p) => p.kind === kind)!;
  const edit = (kind: Parameters<typeof provider>[0]) => can.manage && <EditProvider compact siteId={siteId} provider={provider(kind)} />;
  const [registrar, hosting] = [provider("registrar"), provider("hosting")];
  const { pay, reseller } = providers;

  const answer = expiryAnswer(dates);
  const automatic = renewsItself(ssl?.issuer);
  const itself = dates[0]?.kind === "ssl" && automatic;
  const where = dates[0]?.kind === "domain" ? (pay?.at ?? registrar.name) : null;

  const plans = data.renewals.filter((r) => r.kind === "hosting");
  const others = [...plans.slice(1), ...data.renewals.filter((r) => r.kind !== "hosting")];
  const plan = plans[0];
  const renewalName = (r: (typeof plans)[number]) => (r.canManage ? <Link href={`/renewals/${r.renewalId}`} className={textLink}>{r.name}</Link> : r.name);
  const renewalRows = (r: (typeof plans)[number]): [string, ReactNode][] => [["Renews on", date(r.expiresAt)], ...(r.cost ? [["Cost", <span key="c" className="num">{r.cost}</span>] as [string, ReactNode]] : []), ...(r.owner ? [["Owner", r.owner] as [string, ReactNode]] : [])];

  const rows = dnsRows(dns.normal, dns.seen);
  const changed = rows.some((r) => r.changed);
  const records = dnsAnswer(rows, problems);
  /** Whose record it is, in words. */
  const owners: Record<string, string | null> = { "Email (MX)": provider("email").name, Nameservers: provider("dns").name };

  return (
    <div className="grid grid-cols-1 gap-4">
      <Question
        question="What expires next, and where do we renew?" tone={answer.tone}
        answer={answer.text + (itself ? `, renews by itself (${itself})` : "")}
        hint={where && `Renew it at ${where}`}
      >
        {can.manage && <LinkButton variant="secondary" href={`/renewals/new?site=${siteId}`}><Plus /> Add renewal</LinkButton>}
      </Question>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Card title="Domain" hint={data.registrable} actions={expiry && <DaysLeft days={expiry.daysLeft} />} className="flex flex-col">
          <Details
            items={[
              ["Expires on", expiry && <>{date(expiry.expiresAt)} <span className="type-hint text-hint">{expiry.source === "manual" ? "by hand" : `from ${SOURCE_LABELS[expiry.source]}`}</span></>],
              ["Bought at", <Editable key="b" edit={edit("registrar")}><ProviderValue provider={registrar} /></Editable>],
              ...(reseller ? [["Reseller", <Sourced key="r" source="auto">{reseller.name}</Sourced>] as [string, ReactNode]] : []),
              ...(pay ? [["We pay at", (
                <Editable key="p" edit={can.manage && <EditPay compact siteId={siteId} pay={pay} />}>
                  {pay.at || pay.url ? <Company name={pay.at} url={pay.url} /> : <span className="text-hint">Not entered yet</span>}
                </Editable>
              )] as [string, ReactNode]] : []),
              ["Transfer lock", domain?.transferLocked == null ? null : domain.transferLocked ? "On" : "Off"],
              ...(domain?.statuses.some(isBadStatus) ? [["Registry status", <span key="s" className="flex flex-wrap gap-1.5">{domain.statuses.filter(isBadStatus).map((s) => <Badge key={s} tone="bad" icon={CircleX}>{s}</Badge>)}</span>] as [string, ReactNode]] : []),
              ["Last lookup", date(domain?.checkedAt, true)],
            ]}
          />
          {domain?.error && <div className="mt-4"><Notice tone="warn" title="The last lookup failed">{domain.error}{domain.expiresAt ? ". The data above is from the last good one." : ""}</Notice></div>}
          {(can.manage || can.run) && (
            <div className="mt-auto flex flex-wrap gap-2 pt-4">
              {can.manage && (
                <FormDialog label="Set the date by hand" icon={<CalendarDays />} title="Expiry date by hand" description="Used when the lookup gives no date. Empty it to remove it." action={saveManualExpiryAction.bind(null, siteId)} submit="Save date" done="Date saved.">
                  <Field label="Expiry date"><Input name="date" type="date" defaultValue={domain?.manualExpiresAt?.toISOString().slice(0, 10)} /></Field>
                </FormDialog>
              )}
              {can.run && <ActionButton action={runJobAction.bind(null, "monitoring.whois_refresh", siteId)} done="Queued. The new data shows here in a moment."><RefreshCw /> Refresh</ActionButton>}
            </div>
          )}
        </Card>
        <Card title="SSL certificate" hint="The lock in the browser" actions={ssl?.validTo && <DaysLeft days={ssl.daysLeft} />}>
          {ssl ? (
            <div className="space-y-4">
              <Details
                items={[
                  ["Expires on", date(ssl.validTo)],
                  ["Valid", ssl.isValid === null ? null : <Badge key="v" tone={ssl.isValid ? "ok" : "bad"} icon={ssl.isValid ? CircleCheck : CircleX}>{ssl.isValid ? "Yes" : "No"}</Badge>],
                  ["Issued by", ssl.issuer],
                  ...(automatic ? [["Renewal", "By itself, on the server"] as [string, ReactNode]] : []),
                  ["Covers", ssl.isValid && <>{host} <span className="type-hint block text-hint">The address we open. We don&apos;t check others</span></>],
                  ["Last check", date(ssl.checkedAt, true)],
                ]}
              />
              {ssl.error && <Notice tone={ssl.isValid === false ? "error" : "warn"} title={ssl.isValid === false ? "Not valid" : "The last check failed"}>{ssl.error}</Notice>}
            </div>
          ) : <p className="text-muted">Not checked yet. It runs once an hour.</p>}
        </Card>
        <div id="providers" className="grid scroll-mt-20">
          <Card title="Hosting" hint={plan ? renewalName(plan) : "The server the site runs on"} actions={plan && <DaysLeft days={plan.daysLeft} />}>
            <Details
              items={[
                ["Provider", <Editable key="h" edit={edit("hosting")}><ProviderValue provider={hosting} hidden={!!providers.proxy && hosting.source === "auto"} /></Editable>],
                ...(providers.network ? [["Network", <span key="n" className="text-muted">{providers.network}</span>] as [string, ReactNode]] : []),
                ...(hosting.notes ? [["Account", hosting.notes] as [string, ReactNode]] : []),
                ...(plan ? renewalRows(plan) : [["Renews on", <span key="d" className="text-hint">No date yet</span>] as [string, ReactNode]]),
              ]}
            />
            {!plan && can.manage && <p className="type-hint mt-4 text-hint">Add a renewal of the kind Hosting, and its date and cost show here.</p>}
            {providers.error && <div className="mt-4"><Notice tone="warn" title="The last hosting lookup failed">{providers.error}</Notice></div>}
          </Card>
        </div>
        {others.map((r) => (
          <Card key={r.key} title={RENEWAL_LABELS[r.kind]} hint={renewalName(r)} actions={<DaysLeft days={r.daysLeft} />}><Details items={renewalRows(r)} /></Card>
        ))}
      </div>
      <section id="dns" className="scroll-mt-20">
        <Card
          title="DNS & email"
          hint={dns.seen && <Numbers>{changed ? `Normal is how it was on ${dns.setAt ? formatDate(dns.setAt, timezone) : "the first check"}. The changed values are marked` : "Checked once an hour"}</Numbers>}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {dns.seen && records.tone !== "off" && <Badge tone={records.tone} icon={changed ? TriangleAlert : CircleCheck}>{records.text}</Badge>}
              {changed && can.accept && (
                <ActionButton action={acceptChangeAction.bind(null, siteId, "dns")} done="Accepted. This is the normal state now." confirm="Accept the current records, nameservers and transfer lock as the normal ones? Do this only if the change was planned.">Intentional change</ActionButton>
              )}
            </div>
          }
        >
          {records.tone !== "off" ? (
            <Table head={["Record", ...(changed ? [{ label: "Normal", className: "max-sm:min-w-44" }] : []), { label: "Now", className: "max-sm:min-w-44" }]}>
              {rows.map((r) => (
                <tr key={r.label}>
                  <td className="whitespace-nowrap"><p className="type-label">{r.label}</p>{owners[r.label] && <p className="type-hint text-muted">{owners[r.label]}</p>}</td>
                  {changed && <td><Cell list={r.normal} marked={(v) => !!r.now && !r.now.includes(v)} note="gone now" /></td>}
                  <td><Cell list={r.now} marked={(v) => !!r.normal && !r.normal.includes(v)} note="new" /></td>
                </tr>
              ))}
            </Table>
          ) : <p className="text-muted">Not checked yet. It runs once an hour.</p>}
          {email && <div className="mt-4 border-t border-line pt-4">{email}</div>}
        </Card>
      </section>
    </div>
  );
}
