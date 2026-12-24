import type { Metadata } from "next";
import { activityActors, listActivity } from "@/core/activity/service";
import { requirePage } from "@/core/auth/session";
import { isUuid } from "@/core/validation";
import { formatDate } from "@/ui/format";
import { Button, Empty, Input, LinkButton, PageHeader, Select, Table } from "@/ui/kit";

export const metadata: Metadata = { title: "Activity log" };

export default async function ActivityPage({ searchParams }: PageProps<"/admin/activity">) {
  const user = await requirePage("core.activity.read");
  const params = await searchParams;
  const get = (k: string) => (typeof params[k] === "string" ? params[k].trim().slice(0, 100) : "");
  const f = { user: get("user"), action: get("action"), target: get("target") };
  const [{ rows, hasMore, page }, actors] = await Promise.all([
    listActivity(user, {
      userId: isUuid(f.user) ? f.user : undefined, action: f.action, target: f.target,
      page: Math.min(10_000, Math.trunc(Number(get("page"))) || 1),
    }),
    activityActors(user),
  ]);
  const filtered = Object.values(f).some(Boolean);
  const link = (p: number) => `/admin/activity?${new URLSearchParams({ ...f, page: String(p) })}`;
  return (
    <>
      <PageHeader title="Activity log" />
      <form className="mb-4 flex flex-wrap gap-2">
        <Select name="user" defaultValue={f.user} aria-label="User" className="w-auto">
          <option value="">All users</option>
          {actors.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}
        </Select>
        <Input name="action" defaultValue={f.action} placeholder="Action, e.g. site.update" aria-label="Action" className="max-w-52" />
        <Input name="target" defaultValue={f.target} placeholder="Target, e.g. example.com" aria-label="Target" className="max-w-52" />
        <Button type="submit" variant="secondary">Filter</Button>
        {filtered && <LinkButton href="/admin/activity" variant="ghost">Clear</LinkButton>}
      </form>
      {rows.length ? (
        <Table head={["When", "Who", "Action", "Target", "IP", "Details"]}>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap">{formatDate(r.createdAt, user.workspace.timezone)}</td>
              <td>{r.actorLabel}</td>
              <td><code>{r.action}</code></td>
              <td>{r.targetName ?? r.targetType ?? "–"}</td>
              <td>{r.ip ?? "–"}</td>
              <td>
                {r.data && Object.keys(r.data).length > 0 ? (
                  <details>
                    <summary>Show</summary>
                    <pre className="mt-2 max-w-md text-xs break-words whitespace-pre-wrap">{JSON.stringify(r.data, null, 2)}</pre>
                  </details>
                ) : "–"}
              </td>
            </tr>
          ))}
        </Table>
      ) : <Empty>{filtered ? "Nothing matches these filters." : "Nothing has been logged yet."}</Empty>}
      <div className="mt-4 flex gap-2">
        {page > 1 && <LinkButton variant="secondary" href={link(page - 1)}>Newer</LinkButton>}
        {hasMore && <LinkButton variant="secondary" href={link(page + 1)}>Older</LinkButton>}
      </div>
    </>
  );
}
