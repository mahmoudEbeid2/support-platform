import { Archive, KeyRound, Plus } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { ACCOUNT_KINDS, type AccountKind } from "@/modules/vault/constants";
import { openRun } from "@/modules/vault/cleanup/runs";
import { listMailboxes } from "@/modules/vault/mailboxes";
import { listAccounts } from "@/modules/vault/service";
import { AccountDialog } from "@/modules/vault/ui/account-dialog";
import { AccountsList } from "@/modules/vault/ui/accounts-list";
import { BulkImport } from "@/modules/vault/ui/bulk-import";
import { ManyCleanUp } from "@/modules/vault/ui/many-cleanup";
import { ImportTotp } from "@/modules/vault/ui/totp-dialogs";
import { can } from "@/core/permissions/can";
import { Button, Empty, LinkButton, Notice, PageHeader } from "@/ui/kit";
import { formContext } from "./context";

export const metadata: Metadata = { title: "Accounts" };

export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  const [user, q] = [await requirePage("vault.read"), await searchParams];
  if (q.status === "archived") {
    const old = await listAccounts(user, { archived: true });
    return (
      <>
        <PageHeader title="Archived accounts" sub="Open one to restore it."><LinkButton href="/accounts" variant="secondary">Back to accounts</LinkButton></PageHeader>
        {old.length ? <AccountsList accounts={old} /> : <Empty icon={Archive}>Nothing is archived.</Empty>}
      </>
    );
  }
  const cleans = can(user, "vault.cleanup");
  const [accounts, context, boxes, run] = await Promise.all([listAccounts(user), formContext(user), cleans ? listMailboxes(user) : [], cleans ? openRun(user) : null]);
  const boxSites = [...new Map(boxes.map((b) => [b.siteId, { id: b.siteId, name: b.site, count: boxes.filter((x) => x.siteId === b.siteId).length }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const start = { kind: ACCOUNT_KINDS.find((k) => k === q.kind) as AccountKind | undefined, provider: typeof q.provider === "string" ? q.provider : undefined };
  const add = (variant?: "secondary") => context && <AccountDialog key={`${q.add}`} open={!variant && q.add === "1"} start={start} context={context} trigger={<Button variant={variant}><Plus /> Add account</Button>} />;
  return (
    <>
      <PageHeader title="Accounts" sub="Where the domains, the hosting and everything else is, and who can get in.">
        {context && <BulkImport companies={Object.fromEntries(context.sites.flatMap((s) => (s.found.email_hosting?.[0] ? [[s.id, s.found.email_hosting[0]]] : [])))} problem={context.problem} />}
        {context && <ImportTotp accounts={accounts.map(({ id, name, provider, username, hasTotp }) => ({ id, name, provider, username, hasTotp }))} />}
        {boxSites.length > 0 && <ManyCleanUp sites={boxSites} openId={run} tz={user.workspace.timezone} />}
        {context && <LinkButton href="/accounts/log" variant="secondary">Access log</LinkButton>}
        {context && <LinkButton href="/accounts?status=archived" variant="secondary">Archived</LinkButton>}
        {add()}
      </PageHeader>
      {context?.problem && <div className="mb-4"><Notice tone="warn" title="The vault isn't set up">{context.problem} Nothing can be saved until then.</Notice></div>}
      {accounts.length ? <AccountsList accounts={accounts} /> : (
        <Empty icon={KeyRound} action={add("secondary")}>{context ? "No accounts yet. Add the first one, and its sites are found for you." : "There are no accounts for you yet."}</Empty>
      )}
    </>
  );
}
