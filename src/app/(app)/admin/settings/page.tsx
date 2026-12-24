import { CircleCheck, CircleOff, CircleX, Clock } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { db } from "@/core/db/client";
import { recentNotifications } from "@/core/notifications/service";
import { saveSettingsAction, setModuleAction, testAlertAction } from "@/core/settings/actions";
import { getCoreSettings, getSettings, listModules } from "@/core/settings/service";
import type { MonitoringSettings } from "@/modules/monitoring/config";
import { MonitoringSettingsCard } from "@/modules/monitoring/ui/settings-form";
import { ActionButton, SettingsForm } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Card, Field, Input, PageHeader, Select, Textarea } from "@/ui/kit";
import { SectionNav } from "./section-nav";

export const metadata: Metadata = { title: "Settings" };

const SENT = {
  sent: { label: "Sent", tone: "ok", icon: CircleCheck },
  failed: { label: "Failed", tone: "bad", icon: CircleX },
  pending: { label: "Waiting", tone: "neutral", icon: Clock },
} as const;

/** "monitoring.site_down" is "Site down". */
const eventName = (type: string) => type.slice(type.indexOf(".") + 1).replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase());

export default async function SettingsPage() {
  const user = await requirePage("core.settings.manage");
  const { id, name, timezone } = user.workspace;
  const [settings, modules, sent, monitoring] = await Promise.all([
    getCoreSettings(db, id),
    listModules(user),
    recentNotifications(user),
    user.enabledModules.has("monitoring") ? getSettings<MonitoringSettings>(db, id, "monitoring") : null,
  ]);
  const zones = [...new Set([timezone, "UTC", ...Intl.supportedValuesOf("timeZone")])].sort();
  const sections = [
    { id: "workspace", label: "Workspace and alerts" },
    ...(monitoring ? [{ id: "monitoring", label: "Monitoring" }] : []),
    { id: "notifications", label: "Latest alerts" },
    { id: "danger", label: "Danger zone" },
  ];
  return (
    <>
      <PageHeader title="Settings" sub="For everyone in this workspace." />
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[12rem_minmax(0,1fr)]">
        <SectionNav items={sections} />
        <div className="min-w-0 max-w-4xl space-y-6 *:scroll-mt-20">
          <div id="workspace">
            <Card title="Workspace and alerts" hint="Problems go to these emails and to Telegram">
              <SettingsForm action={saveSettingsAction} submit="Save settings">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Workspace name"><Input name="name" defaultValue={name} maxLength={100} required /></Field>
                  <Field label="Timezone" hint="Used for dates in the app and in alerts, and for job schedules.">
                    <Select name="timezone" defaultValue={timezone}>{zones.map((z) => <option key={z}>{z}</option>)}</Select>
                  </Field>
                  <Field label="Alert emails" hint="One per line. Empty sends to every active Owner.">
                    <Textarea name="alertEmails" rows={3} defaultValue={settings.alertEmails.join("\n")} />
                  </Field>
                  <Field label="Telegram chat ID" hint="Add the bot to your group, then enter the group's ID. It usually starts with -100.">
                    <Input name="telegramChatId" defaultValue={settings.telegramChatId} className="num" />
                  </Field>
                </div>
              </SettingsForm>
            </Card>
          </div>
          {monitoring && <div id="monitoring"><MonitoringSettingsCard settings={monitoring} /></div>}
          <div id="notifications">
            <Card title="Latest alerts" hint="What we sent, and whether it arrived" actions={<ActionButton action={testAlertAction}>Send test alert</ActionButton>}>
              {sent.length ? (
                <ul className="divide-y divide-line">
                  {sent.map((n) => {
                    const look = SENT[n.status];
                    return (
                      <li key={n.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                        <div className="min-w-0">
                          <p className="type-label">{eventName(n.type)}</p>
                          <p className="type-hint wrap-anywhere text-muted">{n.channel === "telegram" ? "Telegram" : "Email"} to <span className={n.channel === "telegram" ? "num" : undefined}>{n.recipient}</span></p>
                          {n.error && <p className="type-hint mt-1 wrap-anywhere text-bad-text">{n.error}</p>}
                        </div>
                        <div className="type-hint flex items-center gap-3 text-hint"><RelativeTime date={n.createdAt} exact={formatDate(n.createdAt, timezone)} /><Badge tone={look.tone} icon={look.icon}>{look.label}</Badge></div>
                      </li>
                    );
                  })}
                </ul>
              ) : <p className="text-muted">Nothing sent yet. Send a test alert to check both channels.</p>}
            </Card>
          </div>
          <div id="danger">
            <Card title="Danger zone" hint="Turning off a module stops its pages and jobs for everyone. Its data stays." className="border-bad-border">
              <ul className="divide-y divide-line">
                {modules.map((m) => (
                  <li key={m.key} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <span className="flex flex-wrap items-center gap-2"><span className="type-label">{m.name}</span> {m.enabled ? <Badge tone="ok" icon={CircleCheck}>On</Badge> : <Badge tone="off" icon={CircleOff}>Off</Badge>}</span>
                    {m.enabled
                      ? <ActionButton variant="danger" action={setModuleAction.bind(null, m.key, false)} done={`${m.name} is off.`} confirm={`Turn off ${m.name}? Its pages and jobs stop for everyone. Its data stays.`}>Turn off</ActionButton>
                      : <ActionButton action={setModuleAction.bind(null, m.key, true)} done={`${m.name} is on.`}>Turn on</ActionButton>}
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        </div>
      </div>
    </>
  );
}
