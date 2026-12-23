import Link from "next/link";
import type { ReactNode } from "react";
import { runJobAction } from "@/core/jobs/actions";
import { acceptChangeAction, saveManualExpiryAction } from "@/modules/monitoring/actions";
import { isBadStatus } from "@/modules/monitoring/domain/parse";
import type { getSiteRenewals } from "@/modules/monitoring/renewals";
import { ActionButton, ActionForm } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Card, Details, Field, Input, LinkButton, Notice, Table, textLink } from "@/ui/kit";
import { DaysLeft } from "./days-left";
import { RENEWAL_LABELS, SOURCE_LABELS } from "./labels";

const list = (v?: string[]) => (v ? v.join(", ") || "none" : null);

export function SiteRenewals({ siteId, data, timezone, can }: {
  siteId: string;
  data: Awaited<ReturnType<typeof getSiteRenewals>>;
  timezone: string;
  can: { manage: boolean; run: boolean; accept: boolean };
}) {
  const { domain, expiry, ssl, dns } = data;
  const date = (d: Date | null | undefined, withTime = false) => (d ? formatDate(d, timezone, withTime) : null);
  const { normal, seen } = dns;
  const rows: [string, string | null, string | null][] = [
    ["A", list(normal?.a), list(seen?.a)],
    ["MX", list(normal?.mx), list(seen?.mx)],
    ["Nameservers", list(normal?.ns), list(seen?.ns)],
    ["Transfer lock", normal?.locked === undefined ? null : normal.locked ? "on" : "off", seen?.locked === undefined ? null : seen.locked ? "on" : "off"],
  ];
  const changed = rows.some(([, a, b]) => a !== null && b !== null && a !== b);
  const statuses: ReactNode = domain?.statuses.length ? (
    <span className="flex flex-wrap gap-1.5">{domain.statuses.map((s) => <Badge key={s} tone={isBadStatus(s) ? "bad" : "neutral"}>{s}</Badge>)}</span>
  ) : null;
  return (
    <>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card
          title={`Domain: ${data.registrable}`}
          actions={can.run && <ActionButton action={runJobAction.bind(null, "monitoring.whois_refresh", siteId)} showOk>Refresh domain data</ActionButton>}
        >
          <div className="space-y-4">
            <Details
              items={[
                ["Expires", expiry && <span className="flex flex-wrap items-center gap-2">{date(expiry.expiresAt)} <DaysLeft days={expiry.daysLeft} /></span>],
                ["Source", expiry && SOURCE_LABELS[expiry.source]],
                ["Statuses", statuses],
                ["Transfer lock", domain?.transferLocked == null ? null : domain.transferLocked ? "On" : "Off"],
                ["Nameservers", domain?.nameservers.join(", ")],
                ["Registrar", domain?.registrar],
                ["Last lookup", date(domain?.checkedAt, true)],
              ]}
            />
            {domain?.error && <Notice tone="warn">The last lookup failed: {domain.error}{domain.expiresAt ? ". The data above is from the last good one." : ""}</Notice>}
            {can.manage && (
              <ActionForm action={saveManualExpiryAction.bind(null, siteId)} submit="Save date">
                <Field label="Expiry date by hand" hint="Used when the lookup gives no date. Empty it to remove it." className="max-w-72">
                  <Input name="date" type="date" defaultValue={domain?.manualExpiresAt?.toISOString().slice(0, 10)} />
                </Field>
              </ActionForm>
            )}
          </div>
        </Card>
        <Card title="SSL certificate">
          {ssl ? (
            <div className="space-y-4">
              <Details
                items={[
                  ["Valid", ssl.isValid === null ? null : <Badge key="v" tone={ssl.isValid ? "good" : "bad"}>{ssl.isValid ? "yes" : "no"}</Badge>],
                  ["Expires", ssl.validTo && <span className="flex flex-wrap items-center gap-2">{date(ssl.validTo)} <DaysLeft days={ssl.daysLeft} /></span>],
                  ["Issuer", ssl.issuer],
                  ["Last check", date(ssl.checkedAt, true)],
                ]}
              />
              {ssl.error && <Notice tone={ssl.isValid === false ? "error" : "warn"}>{ssl.isValid === false ? `Not valid: ${ssl.error}` : `The last check failed: ${ssl.error}`}</Notice>}
            </div>
          ) : <p className="text-muted">Not checked yet. It runs once an hour.</p>}
        </Card>
      </div>
      <section id="dns" className="scroll-mt-6">
        <Card
          title="DNS records"
          actions={changed && can.accept && (
            <ActionButton action={acceptChangeAction.bind(null, siteId, "dns")} confirm="Accept the current records, nameservers and transfer lock as the normal ones? Do this only if the change was planned.">Intentional change</ActionButton>
          )}
        >
          {seen ? (
            <>
              <Table head={["Record", "Normal", "Now"]}>
                {rows.map(([name, a, b]) => (
                  <tr key={name}>
                    <td className="whitespace-nowrap">{name}</td>
                    <td className="break-words">{a ?? "–"}</td>
                    <td className={`break-words ${a !== null && b !== null && a !== b ? "font-medium text-warn" : ""}`}>{b ?? "–"}</td>
                  </tr>
                ))}
              </Table>
              <p className="mt-3 text-xs text-muted">The normal values are from {date(dns.setAt, true) ?? "the first check"}.</p>
            </>
          ) : <p className="text-muted">Not checked yet. It runs once an hour.</p>}
        </Card>
      </section>
      <Card title="Other renewals" actions={can.manage && <LinkButton variant="outline" href={`/renewals/new?site=${siteId}`}>Add renewal</LinkButton>}>
        {data.renewals.length ? (
          <ul className="space-y-2">
            {data.renewals.map((r) => (
              <li key={r.key} className="flex flex-wrap items-center gap-2">
                {r.canManage ? <Link href={`/renewals/${r.renewalId}`} className={textLink}>{r.name}</Link> : r.name}
                <span className="text-muted">{RENEWAL_LABELS[r.kind]}, {date(r.expiresAt)}</span>
                <DaysLeft days={r.daysLeft} />
              </li>
            ))}
          </ul>
        ) : <p className="text-muted">No hosting, license or email renewals for this site.</p>}
      </Card>
    </>
  );
}
