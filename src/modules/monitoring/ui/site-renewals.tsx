import { Pencil, Plus, RefreshCw } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { runJobAction } from "@/core/jobs/actions";
import { acceptChangeAction, saveManualExpiryAction, saveWhereWePayAction } from "@/modules/monitoring/actions";
import { isBadStatus } from "@/modules/monitoring/domain/parse";
import type { getSiteProviders } from "@/modules/monitoring/providers/service";
import type { getSiteRenewals } from "@/modules/monitoring/renewals";
import { ActionButton, FormDialog } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Card, Details, Field, Input, LinkButton, Notice, Table, Textarea, textLink } from "@/ui/kit";
import { DaysLeft } from "@/ui/status";
import { Company } from "./bought-at";
import { RENEWAL_LABELS, SOURCE_LABELS } from "./labels";

/** Null: never seen. */
type Values = string[] | null;
const values = (v?: string[]): Values => (v ? [...new Set(v)] : null);
const lock = (v?: boolean): Values => (v === undefined ? null : [v ? "On" : "Off"]);

/** One value per line. The ones in `marked` are what changed. */
const Cell = ({ list, marked, note }: { list: Values; marked: (v: string) => boolean; note: string }) =>
  list === null ? "–" : list.length === 0 ? <span className="text-muted">None</span> : (
    <ul className="space-y-1">
      {list.map((v) => (
        <li key={v} className="num break-all">
          {marked(v) ? <mark className="rounded-control border border-warn-border bg-warn-bg px-1.5 py-0.5 text-warn-text">{v}<span className="sr-only"> ({note})</span></mark> : v}
        </li>
      ))}
    </ul>
  );

type Providers = Awaited<ReturnType<typeof getSiteProviders>>;

/** The value, and who says so. */
const From = ({ source, children }: { source: string; children: ReactNode }) => <span className="flex flex-wrap items-center gap-2">{children} <Badge>{source}</Badge></span>;

function WhereWePay({ siteId, pay }: { siteId: string; pay: NonNullable<Providers["pay"]> }) {
  const known = pay.at || pay.login || pay.url || pay.notes;
  return (
    <Card
      title="Where we pay"
      hint="Entered by hand. The lookup never changes it"
      actions={
        <FormDialog label="Edit" icon={<Pencil />} title="Where we pay" description="Where this domain is renewed. The alerts carry the company and the link." action={saveWhereWePayAction.bind(null, siteId)} submit="Save" done="Saved.">
          <Field label="Company and account" hint="For example: Hostinger – client account"><Input name="at" defaultValue={pay.at ?? ""} maxLength={120} autoComplete="off" /></Field>
          <Field label="Login email or username" hint="Never the password."><Input name="login" defaultValue={pay.login ?? ""} maxLength={200} autoComplete="off" /></Field>
          <Field label="Renewal link"><Input name="url" type="url" placeholder="https://" defaultValue={pay.url ?? ""} maxLength={2000} autoComplete="off" /></Field>
          <Field label="Notes" hint="Nothing secret: no passwords, codes or card numbers."><Textarea name="notes" rows={3} defaultValue={pay.notes ?? ""} maxLength={1000} /></Field>
        </FormDialog>
      }
    >
      {known ? (
        <Details
          items={[
            ["Company and account", pay.at && <From key="a" source="By hand"><span className="wrap-anywhere">{pay.at}</span></From>],
            ["Login", pay.login && <From key="l" source="By hand"><span className="wrap-anywhere">{pay.login}</span></From>],
            ["Renewal link", pay.url && <From key="u" source="By hand"><Company name={null} url={pay.url} /></From>],
            ["Notes", pay.notes && <From key="n" source="By hand"><span className="whitespace-pre-line wrap-anywhere">{pay.notes}</span></From>],
          ]}
        />
      ) : <p className="text-muted">Not entered yet. With it, an expiry alert says exactly where to renew.</p>}
    </Card>
  );
}

export function SiteRenewals({ siteId, data, registrar, reseller, pay, timezone, can, providers }: {
  siteId: string;
  data: Awaited<ReturnType<typeof getSiteRenewals>>;
  registrar: Providers["items"][number];
  reseller: Providers["reseller"];
  pay: Providers["pay"];
  timezone: string;
  can: { manage: boolean; run: boolean; accept: boolean };
  /** The card with who runs what. */
  providers: ReactNode;
}) {
  const { domain, expiry, ssl, dns } = data;
  const date = (d: Date | null | undefined, withTime = false) => (d ? formatDate(d, timezone, withTime) : null);
  const { normal, seen } = dns;
  const auto = SOURCE_LABELS[domain?.source ?? ""] ?? "Automatic";
  const rows: [string, Values, Values][] = [
    ["A", values(normal?.a), values(seen?.a)],
    ["MX (email)", values(normal?.mx), values(seen?.mx)],
    ["Nameservers", values(normal?.ns), values(seen?.ns)],
    ["Transfer lock", lock(normal?.locked), lock(seen?.locked)],
  ];
  const changed = rows.some(([, a, b]) => a && b && a.join() !== b.join());
  const expires = (d: Date, days: number | null) => <span className="flex flex-wrap items-center gap-2">{date(d)} <DaysLeft days={days} /></span>;
  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <Card
          title="Domain"
          hint={data.registrable}
          actions={can.run && <ActionButton action={runJobAction.bind(null, "monitoring.whois_refresh", siteId)} done="Queued. The new data shows here in a moment."><RefreshCw /> Refresh domain data</ActionButton>}
        >
          <div className="space-y-4">
            <Details
              items={[
                ["Expires", expiry && expires(expiry.expiresAt, expiry.daysLeft)],
                ["Bought at", registrar.name && <From key="r" source={registrar.source === "manual" ? "By hand" : auto}><Company name={registrar.name} url={registrar.url} /></From>],
                ["Reseller", reseller && <From key="s" source={auto}>{reseller.name}</From>],
                ["Date comes from", expiry && SOURCE_LABELS[expiry.source]],
                ["Registry status", domain?.statuses.length ? <span className="flex flex-wrap gap-1.5">{domain.statuses.map((s) => <Badge key={s} tone={isBadStatus(s) ? "bad" : "neutral"}>{s}</Badge>)}</span> : null],
                ["Transfer lock", domain?.transferLocked == null ? null : domain.transferLocked ? "On" : "Off"],
                ["Last lookup", date(domain?.checkedAt, true)],
              ]}
            />
            {domain?.error && <Notice tone="warn" title="The last lookup failed">{domain.error}{domain.expiresAt ? ". The data above is from the last good one." : ""}</Notice>}
            {can.manage && (
              <FormDialog label="Set the date by hand" title="Expiry date by hand" description="Used when the lookup gives no date. Empty it to remove it." action={saveManualExpiryAction.bind(null, siteId)} submit="Save date" done="Date saved.">
                <Field label="Expiry date"><Input name="date" type="date" defaultValue={domain?.manualExpiresAt?.toISOString().slice(0, 10)} /></Field>
              </FormDialog>
            )}
          </div>
        </Card>
        <div className="grid grid-cols-1 gap-4">
          {pay && <WhereWePay siteId={siteId} pay={pay} />}
          <Card title="SSL certificate" hint="The lock in the browser">
            {ssl ? (
              <div className="space-y-4">
                <Details
                  items={[
                    ["Valid", ssl.isValid === null ? null : <Badge key="v" tone={ssl.isValid ? "ok" : "bad"}>{ssl.isValid ? "Yes" : "No"}</Badge>],
                    ["Expires", ssl.validTo && expires(ssl.validTo, ssl.daysLeft)],
                    ["Issued by", ssl.issuer],
                    ["Last check", date(ssl.checkedAt, true)],
                  ]}
                />
                {ssl.error && <Notice tone={ssl.isValid === false ? "error" : "warn"} title={ssl.isValid === false ? "Not valid" : "The last check failed"}>{ssl.error}</Notice>}
              </div>
            ) : <p className="text-muted">Not checked yet. It runs once an hour.</p>}
          </Card>
        </div>
      </div>
      <section id="dns" className="scroll-mt-20">
        <Card
          title="DNS records"
          hint={seen ? `Normal is how it was on ${date(dns.setAt, true) ?? "the first check"}. Changed values are marked` : undefined}
          actions={changed && can.accept && (
            <ActionButton action={acceptChangeAction.bind(null, siteId, "dns")} done="Accepted. This is the normal state now." confirm="Accept the current records, nameservers and transfer lock as the normal ones? Do this only if the change was planned.">Intentional change</ActionButton>
          )}
        >
          {seen ? (
            <Table head={["Record", { label: "Normal", className: "max-sm:min-w-44" }, { label: "Now", className: "max-sm:min-w-44" }]}>
              {rows.map(([name, a, b]) => (
                <tr key={name}>
                  <td className="type-label whitespace-nowrap">{name}</td>
                  <td><Cell list={a} marked={(v) => !!b && !b.includes(v)} note="gone now" /></td>
                  <td><Cell list={b} marked={(v) => !!a && !a.includes(v)} note="new" /></td>
                </tr>
              ))}
            </Table>
          ) : <p className="text-muted">Not checked yet. It runs once an hour.</p>}
        </Card>
      </section>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {providers}
        <Card title="Other renewals" hint="Hosting, licenses and email, entered by hand" actions={can.manage && <LinkButton variant="secondary" href={`/renewals/new?site=${siteId}`}><Plus /> Add renewal</LinkButton>}>
          {data.renewals.length ? (
            <ul className="divide-y divide-line">
              {data.renewals.map((r) => (
                <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    {r.canManage ? <Link href={`/renewals/${r.renewalId}`} className={textLink}>{r.name}</Link> : <span className="type-label">{r.name}</span>}
                    <p className="type-hint text-muted">{RENEWAL_LABELS[r.kind]}, {date(r.expiresAt)}</p>
                  </div>
                  <DaysLeft days={r.daysLeft} />
                </li>
              ))}
            </ul>
          ) : <p className="text-muted">None for this site yet.</p>}
        </Card>
      </div>
    </div>
  );
}
