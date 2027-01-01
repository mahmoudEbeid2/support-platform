import { CircleCheck, CircleOff, Eye } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { mailboxesText, scheduleText, sitesText, SUGGESTED, summaryText, type RunView, type Scope } from "@/modules/vault/cleanup/many";
import { listPolicies } from "@/modules/vault/cleanup/policies";
import { policyRuns } from "@/modules/vault/cleanup/runs";
import { listMailboxes } from "@/modules/vault/mailboxes";
import { RunRows, RunRunning, SkippedList } from "@/modules/vault/ui/many-cleanup";
import { AddSuggested, DeletePolicy, PolicyDialog, PolicySwitch } from "@/modules/vault/ui/policies";
import { AutoRefresh } from "@/ui/auto-refresh";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Card, Notice } from "@/ui/kit";
import { SettingsFrame } from "../../settings-frame";

export const metadata: Metadata = { title: "Cleanup policies" };

const scopeText = (s: Scope) => (s.kind === "all" ? "All mailboxes" : s.kind === "sites" ? `All mailboxes of ${sitesText(s.ids.length)}` : mailboxesText(s.ids.length));

export default async function CleanupPoliciesPage() {
  const user = await requirePage("vault.cleanup", true);
  const [policies, runs, mailboxes] = await Promise.all([listPolicies(user), policyRuns(user), listMailboxes(user)]);
  const tz = user.workspace.timezone;
  const sites = [...new Map(mailboxes.map((b) => [b.siteId, { id: b.siteId, name: b.site, count: 0 }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const boxes = mailboxes.map(({ id, address, site }) => ({ id, address, site }));
  const suggested = SUGGESTED.filter((s) => !policies.some((p) => p.name === s.name));
  const moving = runs.some((r) => r.state === "preview" || r.state === "running");
  return (
    <SettingsFrame user={user} here="/admin/settings/email/cleanup" title="Cleanup policies" sub="Mailboxes that are cleaned up by themselves, on a schedule." action={<PolicyDialog sites={sites} boxes={boxes} />}>
      {moving && <AutoRefresh seconds={5} />}
      {suggested.length > 0 && (
        <Card title="Suggested" hint="Safe to start with. Every week, for all mailboxes. The first run only looks.">
          <ul className="divide-y divide-line">{suggested.map((s) => <li key={s.name} className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"><span className="text-fg-2">{s.name} <span className="type-hint text-muted">· {scheduleText(s)}</span></span><AddSuggested policy={s} /></li>)}</ul>
        </Card>
      )}
      <Card title={<>Policies <span className="num text-hint">{policies.length}</span></>} hint="Outside Spam and Trash they only move emails to Trash. Each one may clean up the mailboxes that whoever saved it was given.">
        {policies.length ? (
          <ul className="divide-y divide-line">
            {policies.map(({ nextAt, what, who, tried, ...p }) => (
              <li key={p.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="type-label flex flex-wrap items-center gap-2 wrap-anywhere">{p.name} {p.enabled ? <Badge tone="ok" icon={CircleCheck}>On</Badge> : <Badge tone="off" icon={CircleOff}>Off</Badge>}{(p.dryRun || !tried) && <Badge icon={Eye}>{p.dryRun ? "Dry run" : "The next run only looks"}</Badge>}</h3>
                    <p className="text-fg-2">{what} · {scopeText(p.scope)} · {scheduleText(p)}</p>
                    <p className="type-hint text-muted">{nextAt && <>Next run: {formatDate(nextAt, tz)} · </>}Saved by {who}</p>
                  </div>
                  <div className="flex flex-wrap gap-2"><PolicySwitch id={p.id} name={p.name} on={p.enabled} /><PolicyDialog policy={p} sites={sites} boxes={boxes} /><DeletePolicy id={p.id} name={p.name} /></div>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="text-muted">No policy yet. Start with a suggested one.</p>}
      </Card>
      <Card title="Last runs">
        {runs.length ? <ul className="divide-y divide-line">{runs.map((r) => <RunLine key={r.id} run={r} tz={tz} />)}</ul> : <p className="text-muted">Nothing ran yet.</p>}
      </Card>
    </SettingsFrame>
  );
}

function RunLine({ run: r, tz }: { run: RunView; tz: string }) {
  if (r.state === "running") return <li className="py-3 first:pt-0 last:pb-0"><RunRunning view={r} /></li>;
  const text = r.state === "preview" ? `Counting the emails, ${r.rows.filter((x) => x.state !== "preview").length} of ${mailboxesText(r.rows.length)}` : r.state === "failed" ? "It didn't run" : r.summary ? summaryText(r.summary, r.dry) : "Stopped, nothing was changed";
  return (
    <li className="space-y-2 py-3 first:pt-0 last:pb-0">
      <p className="wrap-anywhere text-fg-2"><span className="type-label text-fg">{r.who}</span> {r.dry && <Badge icon={Eye}>Dry run</Badge>} <span className="type-hint text-muted"><RelativeTime date={r.at} exact={formatDate(new Date(r.at), tz)} /></span><span className="num block">{text}{r.state === "cancelled" && r.summary && ", stopped by hand"}</span></p>
      {r.error && <Notice tone="warn">{r.error}</Notice>}
      {r.summary && r.rows.length > 0 && <details><summary className="type-label w-fit rounded-control text-muted">Mailboxes <span className="num">{r.rows.length}</span></summary><div className="mt-2"><RunRows rows={r.rows} /></div></details>}
      <SkippedList skipped={r.skipped} />
    </li>
  );
}
