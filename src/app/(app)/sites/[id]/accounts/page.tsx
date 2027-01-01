import { Archive, ExternalLink, Mail, Pencil, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { db } from "@/core/db/client";
import { seedInbox } from "@/core/settings/sending";
import { vaultProblem } from "@/core/secrets/crypto";
import { policiesOf, type PolicyOfBox } from "@/modules/vault/cleanup/policies";
import { openRun } from "@/modules/vault/cleanup/runs";
import { lastCleanups } from "@/modules/vault/cleanup/service";
import type { CleanupView } from "@/modules/vault/cleanup/words";
import { setMailboxArchivedAction } from "@/modules/vault/actions";
import { FOUND_ROLES, ROLE_LABELS, type SiteRole } from "@/modules/vault/constants";
import { accessOf } from "@/modules/vault/items";
import { listMailboxes, type MailboxView } from "@/modules/vault/mailboxes";
import { siteSpam } from "@/modules/vault/spam/service";
import { accessOptions } from "@/modules/vault/service";
import { CleanUp } from "@/modules/vault/ui/cleanup";
import { ManyCleanUp } from "@/modules/vault/ui/many-cleanup";
import { BoxPolicies } from "@/modules/vault/ui/box-policies";
import { GiveAccess, whoSees } from "@/modules/vault/ui/give-access";
import { BulkImport } from "@/modules/vault/ui/bulk-import";
import { MailboxDialog, type MailSite } from "@/modules/vault/ui/mailbox-dialog";
import { LoginBadge, LoginReport, TestLogin } from "@/modules/vault/ui/login-test";
import { LiveCode } from "@/modules/vault/ui/live-code";
import { Secret } from "@/modules/vault/ui/secret";
import { CopySetup, MailServers } from "@/modules/vault/ui/setup-card";
import { ShareDialog } from "@/modules/vault/ui/share-dialog";
import { SiteSpamLine, SpamButtons, SpamReport } from "@/modules/vault/ui/spam";
import { Usage } from "@/modules/vault/ui/usage";
import { SiteAccountLine } from "@/modules/vault/ui/site-account";
import { CopyButton } from "@/ui/copy-button";
import { ActionButton } from "@/ui/form";
import { Button, Card, Details, textLink } from "@/ui/kit";
import { canShare, shareList, type ShareView } from "../../../accounts/share-list";
import { accountsOf } from "../accounts-of";
import { loadTab } from "../load";

const out = (label: string, url: string) => <a href={url} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1 wrap-anywhere`}>{label} <ExternalLink size={14} aria-hidden className="shrink-0" /></a>;

export default async function SiteAccountsPage({ params, searchParams }: PageProps<"/sites/[id]/accounts">) {
  const { cleanup } = await searchParams;
  const { user, site, may } = await loadTab((await params).id, "vault.read");
  const manage = may("vault.manage");
  const [accounts, boxes, old] = await Promise.all([accountsOf(user, site.id), listMailboxes(user, { siteId: site.id }), manage ? listMailboxes(user, { siteId: site.id, archived: true }) : []]);
  const [options, given] = manage ? await Promise.all([accessOptions(user), accessOf(user, "mailbox", boxes.map((b) => b.id))]) : [null, {}];
  const shares = Object.fromEntries(await Promise.all(boxes.filter((b) => b.hasPassword && canShare(user, b.canReveal)).map(async (b) => [b.id, await shareList(user, { type: "mailbox", id: b.id })] as const)));
  const cleanups = await lastCleanups(user, boxes.filter((b) => b.canClean).map((b) => b.id));
  const cleans = may("vault.cleanup") && !site.archivedAt && boxes.length > 0;
  const [policies, run] = await Promise.all([site.archivedAt ? {} as Record<string, PolicyOfBox[]> : policiesOf(db, user, boxes), cleans ? openRun(user, site.id) : null]);
  const { linked, found, manage: choices, accounts: list } = accounts!;
  const [spam, seed] = await Promise.all([siteSpam(user, site.id), seedInbox(user.workspace.id).then(Boolean)]);
  const problem = vaultProblem();
  const mailSite: MailSite = { id: site.id, domain: site.registrableDomain, provider: found.email_hosting?.[0] ?? "" };
  const ref = { id: site.id, name: site.name };
  const row = (role: SiteRole, key: string, line: ReactNode, company: string | undefined, accountId?: string) => {
    const a = list.find((x) => x.id === accountId);
    return (
      <li key={key} className="grid gap-x-6 gap-y-2 py-4 first:pt-0 last:pb-0 md:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1.2fr)]">
        <div><h3 className="type-label">{ROLE_LABELS[role]}</h3><p className="type-hint wrap-anywhere text-muted">{company ?? "Company not known"}</p></div>
        <div className="min-w-0">{line}</div>
        {a && (
          <div className="min-w-0 space-y-1">
            {a.username && <p className="flex items-center gap-1 wrap-anywhere text-fg-2">{a.username} <CopyButton text={a.username} what="Username" /></p>}
            {a.hasPassword && <Secret item={{ type: "account", id: a.id }} field="secret" canOpen={a.canReveal} />}
            {a.hasTotp && a.canSeeCodes && <LiveCode accountId={a.id} canOpen />}
            {a.loginUrl && <p>{out("Login page", a.loginUrl)}</p>}
          </div>
        )}
      </li>
    );
  };
  return (
    <div className="grid grid-cols-1 gap-4">
      <Card title="Accounts of this site" hint="Where its domain, hosting, DNS and email are, and if we can get in">
        <ul className="divide-y divide-line">
          {FOUND_ROLES.map((role) => {
            const a = linked.find((l) => l.role === role) ?? null;
            return row(role, role, <SiteAccountLine site={ref} role={role} account={a} manage={choices?.[role] ?? null} change />, found[role]?.[0], a?.accountId);
          })}
          {linked.filter((l) => l.role === "other").map((l) => row("other", l.linkId, <SiteAccountLine site={ref} role="other" account={l} manage={null} />, list.find((a) => a.id === l.accountId)?.provider || undefined, l.accountId))}
        </ul>
      </Card>
      <Card
        title={<>Mailboxes <span className="num text-hint">{boxes.length}</span></>} hint="They belong to this site only"
        actions={!site.archivedAt && (manage || cleans) && (
          <div className="flex flex-wrap gap-2">
            {cleans && <ManyCleanUp site={{ id: site.id, name: site.name, count: boxes.length }} openId={run} tz={user.workspace.timezone} />}
            {manage && <BulkImport siteId={site.id} companies={{ [site.id]: mailSite.provider }} problem={problem} />}
            {manage && <MailboxDialog site={mailSite} problem={problem} trigger={<Button variant="secondary"><Plus /> Add mailbox</Button>} />}
          </div>
        )}
      >
        {spam && <div className="mb-4 flex flex-wrap items-center gap-2"><SiteSpamLine spam={spam} tz={user.workspace.timezone} /></div>}
        {boxes.length ? <ul className="divide-y divide-line">{boxes.map((b) => <Mailbox key={b.id} box={b} policies={policies[b.id] ?? []} cleanup={cleanups[b.id] ?? null} openCleanup={cleanup === b.id} site={mailSite} problem={problem} tz={user.workspace.timezone} seed={seed} share={shares[b.id] ?? null} who={options && <><span className="wrap-anywhere">{whoSees(given[b.id] ?? [], options).join(", ")}</span> <GiveAccess item={{ type: "mailbox", id: b.id }} given={given[b.id] ?? []} options={options} /></>} />)}</ul>
          : <p className="text-muted">{manage ? "No mailbox yet. Import what the hosting company sent, or add one by hand." : "No mailbox yet."}</p>}
        {old.length > 0 && (
          <details className="mt-4 border-t border-line pt-4">
            <summary className="type-label w-fit rounded-control text-muted">Archived <span className="num">{old.length}</span></summary>
            <ul className="mt-3 space-y-2">{old.map((b) => <li key={b.id} className="flex flex-wrap items-center justify-between gap-2"><span className="wrap-anywhere text-fg-2">{b.address}</span><ActionButton action={setMailboxArchivedAction.bind(null, b.id, false)}>Restore</ActionButton></li>)}</ul>
          </details>
        )}
      </Card>
    </div>
  );
}

function Mailbox({ box: b, site, problem, who, share, tz, seed, policies, cleanup, openCleanup }: { policies: PolicyOfBox[]; cleanup: CleanupView | null; /** From the link in the alert. */ openCleanup: boolean; tz: string; /** There is an inbox to send tests to. */ seed: boolean; /** The links that wait. Null for people who can't share. */ share: ShareView[] | null; box: MailboxView; site: MailSite; problem: string | null; /** Null for people who can't change it. */ who: ReactNode }) {
  return (
    <li id={b.id} className="scroll-mt-20 space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="type-label flex items-center gap-2 flex-wrap wrap-anywhere"><Mail size={16} aria-hidden className="shrink-0 text-muted" /> {b.address} <CopyButton text={b.address} what="Address" /> <LoginBadge box={b} tz={tz} /></h3>
          <p className="type-hint flex flex-wrap gap-x-3 text-muted">{b.provider}{b.webmailUrl && out("Webmail", b.webmailUrl)}</p>
        </div>
        {who && (
          <div className="flex gap-1">
            <MailboxDialog site={site} box={b} problem={problem} trigger={<Button variant="ghost" size="icon" aria-label={`Edit ${b.address}`} title="Edit"><Pencil /></Button>} />
            <ActionButton action={setMailboxArchivedAction.bind(null, b.id, true)} title={`Archive ${b.address}?`} confirm="It leaves the list and the search. You can restore it here." variant="ghost" className="w-9 px-0"><Archive aria-label={`Archive ${b.address}`} /></ActionButton>
          </div>
        )}
      </div>
      <Details
        items={[
          ...(b.username !== b.address ? [["Username", <span key="u" className="inline-flex items-center gap-1 wrap-anywhere">{b.username} <CopyButton text={b.username} what="Username" /></span>] as [string, ReactNode]] : []),
          ["Password", b.hasPassword ? <Secret key="p" item={{ type: "mailbox", id: b.id }} field="secret" canOpen={b.canReveal} /> : <span key="p" className="text-hint">None saved</span>],
          ...(b.hasNotes ? [["Private notes", <Secret key="n" item={{ type: "mailbox", id: b.id }} field="notes" canOpen={b.canReveal} />] as [string, ReactNode]] : []),
          ...(who ? [["Who can see it", <span key="w" className="inline-flex flex-wrap items-center gap-1">{who}</span>] as [string, ReactNode]] : []),
          ...(b.quotaUsedMb !== null || b.quotaError || b.canClean ? [["Space", <div key="q" className="space-y-2"><Usage box={b} tz={tz} />{b.canClean && <CleanUp box={{ id: b.id, address: b.address }} last={cleanup} start={openCleanup} tz={tz} />}</div>] as [string, ReactNode]] : []),
          ...(policies.length ? [["Cleanup policies", <BoxPolicies key="c" policies={policies} tz={tz} />] as [string, ReactNode]] : []),
        ]}
      />
      {b.loginStatus === "failed" && b.loginResult && <LoginReport result={b.loginResult} />}
      <SpamReport box={b} tz={tz} />
      <details>
        <summary className="type-label w-fit rounded-control text-muted">Server settings</summary>
        <div className="mt-3"><MailServers mail={b} /></div>
      </details>
      <div className="flex flex-wrap gap-2">
        {b.canTest && <TestLogin id={b.id} />}
        <SpamButtons box={b} seed={seed} />
        <CopySetup mail={b} />
        {share && <ShareDialog item={{ type: "mailbox", id: b.id }} name={b.address} open={share} />}
      </div>
    </li>
  );
}
