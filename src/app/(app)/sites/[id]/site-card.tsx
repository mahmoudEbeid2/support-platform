import { ExternalLink, Pencil } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { can } from "@/core/permissions/can";
import { RESPONSIBILITY_LABELS } from "@/core/sites/constants";
import { linkPath } from "@/modules/links/constants";
import type { LinkView } from "@/modules/links/service";
import { quickLinks } from "@/modules/monitoring/quick-links";
import { Company } from "@/modules/monitoring/ui/bought-at";
import { EditPay, EditProvider, ProviderValue, Sourced, type Providers } from "@/modules/monitoring/ui/site-providers";
import type { getWorkSummary } from "@/modules/worklog/service";
import type { FoundRole } from "@/modules/vault/constants";
import { SiteAccountLine } from "@/modules/vault/ui/site-account";
import { LastWork } from "@/modules/worklog/ui/work-list";
import { Dialog } from "@/ui/dialog";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Avatar, Badge, Details, LinkButton, Notice, textLink } from "@/ui/kit";
import type { AccountsOf } from "./accounts-of";
import type { loadSite } from "./load";

type Loaded = Awaited<ReturnType<typeof loadSite>>;
type WorkSummary = Awaited<ReturnType<typeof getWorkSummary>>;

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-3 border-t border-line pt-4 first:border-0 first:pt-0">
    <h2 className="type-hint font-medium tracking-wide text-hint uppercase">{title}</h2>
    {children}
  </section>
);

const Row = ({ label, edit, children }: { label: string; edit?: ReactNode; children: ReactNode }) => (
  <div className="flex items-start justify-between gap-2">
    <div className="min-w-0">
      <p className="type-hint text-muted">{label}</p>
      <div className="min-w-0 break-words">{children}</div>
    </div>
    {edit}
  </div>
);

const none = (text: string) => <span className="text-hint">{text}</span>;

/** Who, where, and the links: what people look for first. `providers` is null for people who don't see the monitoring, `work` for those who don't see the work log, `accounts` for those who don't see those. */
export function SiteCard({ user, site, providers, work, accounts, design }: Loaded & { /** Undefined: there is none, or they don't see it. */ design?: LinkView; providers: Providers | null; work: WorkSummary | null; accounts: AccountsOf | null }) {
  const resource = { siteId: site.id };
  const manage = can(user, "monitoring.renewals.manage", resource);
  const edit = (label: string, href = `/sites/${site.id}/edit`) => can(user, "core.sites.write", resource) && (
    <LinkButton href={href} variant="ghost" size="icon" className="size-7" aria-label={label} title={label}><Pencil /></LinkButton>
  );
  const provider = (kind: Providers["items"][number]["kind"]) => providers!.items.find((p) => p.kind === kind)!;
  const account = (role: FoundRole) => accounts && (
    <SiteAccountLine site={{ id: site.id, name: site.name }} role={role} account={accounts.linked.find((l) => l.role === role) ?? null} manage={accounts.manage?.[role] ?? null} />
  );
  const ROLES = { registrar: "registrar", hosting: "hosting", dns: "dns", email: "email_hosting" } as const;
  const providerRow = (label: string, kind: Parameters<typeof provider>[0]) => (
    <Row label={label} edit={manage && <EditProvider compact siteId={site.id} provider={provider(kind)} />}>
      <ProviderValue provider={provider(kind)} hidden={kind === "hosting" && !!providers!.proxy && provider(kind).source === "auto"} />
      {provider(kind).notes && <p className="type-hint wrap-anywhere text-muted">Account: {provider(kind).notes}</p>}
      {account(ROLES[kind])}
    </Row>
  );
  const links = site.internal ? quickLinks({ url: site.url, platform: site.platform, links: site.links, payUrl: providers?.pay?.url ?? null }) : null;
  const others = site.links.filter((l) => l.url !== links?.admin && l.url !== links?.panel);
  const notes = site.notes.split(/\n\s*\n/).filter((n) => n.trim()).length;
  const pay = providers?.pay;
  const d = site.discovery;
  const tz = user.workspace.timezone;
  const out = (label: string, url: string) => <a href={url} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1.5 wrap-anywhere`}>{label} <ExternalLink size={14} aria-hidden className="shrink-0" /></a>;
  return (
    <aside aria-label="About this site" className="min-w-0 space-y-4 rounded-card border border-line bg-surface-1 p-4 lg:sticky lg:top-20">
      <Section title="Who">
        <Row label="Client" edit={edit("Edit the client")}>
          {site.client ? (can(user, "core.clients.read") ? <Link href={`/clients/${site.client.id}`} className={textLink}>{site.client.name}</Link> : site.client.name) : none("No client yet")}
        </Row>
        {site.internal && (
          <Row label="Team" edit={edit("Edit the team")}>
            {site.access.length ? (
              <ul className="mt-1 space-y-2">
                {site.access.map((a) => <li key={a.userId} className="flex flex-wrap items-center gap-2"><Avatar name={a.name || a.email} /> <span className="min-w-0 wrap-anywhere">{a.name || a.email}</span>{a.responsibilities.map((r) => <Badge key={r}>{RESPONSIBILITY_LABELS[r].label}</Badge>)}</li>)}
              </ul>
            ) : none("Nobody is assigned")}
          </Row>
        )}
      </Section>
      {design && (
        <Section title="Current design">
          <Row label={`v${design.version.number} since ${formatDate(design.version.at, tz, false)}`}>
            <Link href={linkPath(site.id, design.id)} className={textLink}>{design.name}</Link>
            <span className="type-hint mt-1 block">{out("Open the design", design.url)}</span>
          </Row>
        </Section>
      )}
      {work && (
        <Section title="Last worked on">
          <Row label="Last design update"><LastWork summary={work} type="design" /></Row>
          <Row label="Last technical update"><LastWork summary={work} type="technical" /></Row>
        </Section>
      )}
      {providers && (
        <>
          <Section title="Where it lives">
            {providerRow("Hosting", "hosting")}
            {providerRow("DNS provider", "dns")}
            {providerRow("Email hosting", "email")}
          </Section>
          <Section title="Domain">
            {providerRow("Domain bought at", "registrar")}
            {providers.reseller && <Row label="Through the reseller"><Sourced source="auto" detail={providers.reseller.raw !== providers.reseller.name ? providers.reseller.raw : null}>{providers.reseller.name}</Sourced></Row>}
            {pay && (
              <Row label="We pay at" edit={<EditPay compact siteId={site.id} pay={pay} />}>
                {pay.at || pay.url ? <Company name={pay.at} url={pay.url} /> : none("Not entered yet")}
                {pay.login && <p className="type-hint wrap-anywhere text-muted">Login: {pay.login}</p>}
                {pay.notes && <p className="type-hint wrap-anywhere whitespace-pre-line text-muted">{pay.notes}</p>}
              </Row>
            )}
          </Section>
        </>
      )}
      {site.internal && links && (
        <Section title="Quick links">
          <ul className="space-y-2">
            {links.admin && <li>{out("wp-admin", links.admin)}</li>}
            {links.panel && <li>{out("Hosting panel", links.panel)}</li>}
            {others.map((l) => (
              <li key={l.id} className="flex items-center gap-2">
                {l.color && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: l.color }} />}
                {out(l.label || l.url, l.url)}
              </li>
            ))}
            <li>
              {notes ? (
                <Dialog trigger={<button type="button" className={`${textLink} rounded-control`}>Notes (<span className="num">{notes}</span>)</button>} title="Internal notes" description="Clients don't see these.">
                  <p className="break-words whitespace-pre-wrap text-fg-2">{site.notes}</p>
                </Dialog>
              ) : none("No notes")}
            </li>
          </ul>
        </Section>
      )}
      <details className="border-t border-line pt-4">
        <summary className="type-label w-fit rounded-control text-muted">More details</summary>
        <div className="mt-3 space-y-3">
          <Details
            items={[
              ...(d?.title && d.title !== site.name ? [["Page title", d.title] as [string, string]] : []),
              ...(site.finalHost && site.finalHost !== new URL(site.url).hostname ? [["Opens at", site.finalHost] as [string, string]] : []),
              ...(site.internal && site.externalId ? [["External ID", site.externalId] as [string, string]] : []),
              ["Added", <span key="a" className="num">{formatDate(site.createdAt, tz, false)}</span>],
              ["Last discovery", d ? <RelativeTime key="d" date={d.at} exact={formatDate(d.at, tz)} /> : "Not run yet"],
              // Without the monitoring this is all we know about the dates.
              ...(!providers && d ? [["Domain expires", formatDate(d.domainExpiresAt, tz, false)], ["SSL expires", formatDate(d.sslValidTo, tz, false)]] as [string, string][] : []),
            ]}
          />
          {d?.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}
        </div>
      </details>
    </aside>
  );
}
