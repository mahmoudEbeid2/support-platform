import { ScrollText } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { requirePage } from "@/core/auth/session";
import { isUuid } from "@/core/validation";
import { listVaultEvents, openedBy } from "@/modules/vault/audit";
import { accessOptions } from "@/modules/vault/service";
import { Crumb } from "@/ui/crumbs";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Button, Card, Empty, Field, LinkButton, PageHeader, Select, Table, textLink } from "@/ui/kit";
import { VAULT_WORDS } from "./event-line";

export const metadata: Metadata = { title: "Access log" };

const LIMIT = 200;

/** Who opened what. For one person it is the list to go through when they leave. */
export default async function AccessLogPage({ searchParams }: PageProps<"/accounts/log">) {
  const [user, q] = [await requirePage("vault.manage"), await searchParams];
  const id = (v: unknown) => (typeof v === "string" && isUuid(v) ? v : undefined);
  const [userId, itemId] = [id(q.user), id(q.item)];
  const [events, { people }, opened] = await Promise.all([listVaultEvents(user, { userId, itemId, limit: LIMIT }), accessOptions(user), userId ? openedBy(user, userId) : null]);
  const tz = user.workspace.timezone;
  const person = people.find((p) => p.id === userId);
  const href = (e: { itemId: string; siteId: string | null }) => (e.siteId ? `/sites/${e.siteId}/accounts` : `/accounts/${e.itemId}`);
  return (
    <>
      <Crumb href="/accounts/log" name="Access log" />
      <PageHeader title={person ? `Access report: ${person.name}` : "Access log"} sub="Who opened, copied or changed which account. The passwords themselves are never written down here.">
        <LinkButton href="/accounts" variant="secondary">Back to accounts</LinkButton>
      </PageHeader>
      <form method="get" className="mb-4 flex flex-wrap items-end gap-2">
        {itemId && <input type="hidden" name="item" value={itemId} />}
        <Field label="Person" className="w-full sm:w-64"><Select name="user" defaultValue={userId ?? ""}><option value="">Everyone</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        <Button type="submit" variant="secondary">Show</Button>
        {(userId || itemId) && <LinkButton href="/accounts/log" variant="ghost">Clear</LinkButton>}
      </form>
      <div className="grid gap-4">
        {opened && (
          <Card title="What they opened" hint="If they leave, change the passwords that are still the same.">
            {opened.length ? (
              <ul className="divide-y divide-line">
                {opened.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                    <span><Link href={href({ itemId: o.id, siteId: o.siteId })} className={textLink}>{o.name}</Link> <span className="type-hint text-hint">last opened <RelativeTime date={o.last} exact={formatDate(o.last, tz)} /></span></span>
                    {o.sameSince ? <Badge tone="warn">Password still the same</Badge> : <Badge tone="ok">Changed since</Badge>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-muted">They never opened a password.</p>}
          </Card>
        )}
        {events.length ? (
          <>
            <Table head={["When", "Who", "What", { label: "From", className: "max-sm:hidden" }]}>
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap"><RelativeTime date={e.at} exact={formatDate(e.at, tz)} /></td>
                  <td className="wrap-anywhere">{e.actor}</td>
                  <td className="min-w-40 text-fg-2">{VAULT_WORDS[e.action]} <Link href={href(e)} className={textLink}>{e.itemName}</Link>{e.detail && <span className="type-hint block text-muted">{e.detail}</span>}</td>
                  <td className="num text-muted max-sm:hidden">{e.ip ?? "–"}</td>
                </tr>
              ))}
            </Table>
            {events.length === LIMIT && <p className="type-hint text-hint">The last <span className="num">{LIMIT}</span>. Choose a person to see more of theirs.</p>}
          </>
        ) : <Empty icon={ScrollText}>Nothing yet.</Empty>}
      </div>
    </>
  );
}
