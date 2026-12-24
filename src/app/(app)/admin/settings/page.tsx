import { CircleCheck, CircleOff, CircleX, Clock } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { db } from "@/core/db/client";
import { EMAIL_PROVIDERS, type EmailProvider, providerName } from "@/core/notifications/email/config";
import { emailStatus, recentNotifications } from "@/core/notifications/service";
import { saveSettingsAction, setModuleAction, testAlertAction, setProviderAction, testProviderAction } from "@/core/settings/actions";
import { getCoreSettings, getSettings, listModules } from "@/core/settings/service";
import type { MonitoringSettings } from "@/modules/monitoring/config";
import { MonitoringSettingsCard } from "@/modules/monitoring/ui/settings-form";
import type { TicketSettings } from "@/modules/tickets/config";
import { TicketSettingsCard } from "@/modules/tickets/ui/settings-card";
import type { WorklogSettings } from "@/modules/worklog/config";
import { WorklogSettingsCard } from "@/modules/worklog/ui/reminders";
import { ActionButton, FormDialog, SettingsForm } from "@/ui/form";
import { eventName, formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Card, Field, Input, Notice, Select, Textarea } from "@/ui/kit";
import { SettingsFrame } from "./settings-frame";

export const metadata: Metadata = { title: "Settings" };

const SENT = {
  sent: { label: "Sent", tone: "ok", icon: CircleCheck },
  failed: { label: "Failed", tone: "bad", icon: CircleX },
  pending: { label: "Waiting", tone: "neutral", icon: Clock },
} as const;

/** "at 14:05", or with the date when it wasn't today. */
const failedAt = (at: string, timezone: string) => {
  const full = formatDate(at, timezone);
  const today = formatDate(new Date(), timezone, false);
  return full.startsWith(today) ? `at ${full.slice(-5)}` : `on ${full}`;
};

export default async function SettingsPage() {
  const user = await requirePage("core.settings.manage");
  const { id, name, timezone } = user.workspace;
  const [settings, modules, sent, email, monitoring, tickets, worklog] = await Promise.all([
    getCoreSettings(db, id),
    listModules(user),
    recentNotifications(user),
    emailStatus(user),
    user.enabledModules.has("monitoring") ? getSettings<MonitoringSettings>(db, id, "monitoring") : null,
    user.enabledModules.has("tickets") ? getSettings<TicketSettings>(db, id, "tickets") : null,
    user.enabledModules.has("worklog") ? getSettings<WorklogSettings>(db, id, "worklog") : null,
  ]);
  const providers = [email.primary, email.fallback].filter((p): p is EmailProvider => p !== null);
  const zones = [...new Set([timezone, "UTC", ...Intl.supportedValuesOf("timeZone")])].sort();
  const sections = [
    { id: "workspace", label: "Workspace and alerts" },
    { id: "email", label: "Email" },
    ...(monitoring ? [{ id: "monitoring", label: "Monitoring" }] : []),
    ...(tickets ? [{ id: "tickets", label: "Tickets" }] : []),
    ...(worklog ? [{ id: "worklog", label: "Work log" }] : []),
    { id: "log", label: "Latest alerts" },
    { id: "danger", label: "Danger zone" },
  ];
  return (
    <SettingsFrame user={user} here="/admin/settings" title="Settings" sub="For everyone in this workspace." sections={sections}>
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
      <div id="email">
        <Card title="Email" hint="Who sends our emails. When the first one fails, the other one sends">
          <div className="space-y-4">
            {email.warning && (
              <Notice tone="warn" title={`${providerName[email.warning.provider]} failed ${failedAt(email.warning.at, timezone)}, sent with ${providerName[email.warning.sentWith]}`}>{email.warning.error}</Notice>
            )}
            {email.ignored && <Notice tone="warn">{email.chosen ? <>You chose {providerName[email.chosen]}</> : <>EMAIL_PROVIDER is “{email.ignored}”</>}, but that provider isn&apos;t fully set in .env.</Notice>}
            <ul className="divide-y divide-line rounded-control border border-line">
              {EMAIL_PROVIDERS.map((p) => {
                const missing = email.missing[p];
                return (
                  <li key={p} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2"><span className="type-label">{providerName[p]}</span> {missing.length ? <Badge tone="off" icon={CircleOff}>Not set up</Badge> : email.primary === p ? <Badge tone="ok" icon={CircleCheck}>Sends first</Badge> : <Badge>Takes over when the other fails</Badge>}</p>
                      {missing.length > 0 && <p className="type-hint mt-1 wrap-anywhere text-hint">Still empty in .env: {missing.join(", ")}</p>}
                    </div>
                    {!missing.length && (
                      <div className="flex flex-wrap gap-2">
                        {email.primary !== p && <ActionButton action={setProviderAction.bind(null, p)} done={`${providerName[p]} sends first now.`}>Send with this first</ActionButton>}
                        <ActionButton action={testProviderAction.bind(null, p)}>Send test email</ActionButton>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="type-hint text-hint">Last sent: {email.lastSent?.at ? <><RelativeTime date={email.lastSent.at} exact={formatDate(email.lastSent.at, timezone)} />{email.lastSent.provider && ` with ${providerName[email.lastSent.provider]}`}</> : "nothing yet"}</p>
          </div>
        </Card>
      </div>
      {monitoring && <div id="monitoring"><MonitoringSettingsCard settings={monitoring} /></div>}
      {tickets && <div id="tickets"><TicketSettingsCard settings={tickets} /></div>}
      {worklog && <div id="worklog"><WorklogSettingsCard settings={worklog} /></div>}
      <div id="log">
        <Card title="Latest alerts" hint="What we sent, and whether it arrived" actions={
          <FormDialog label="Send test alert" title="Send test alert" description="Shows up here in a few seconds." action={testAlertAction} submit="Send">
            <Field label="Send with" hint="With one provider, only the emails go out: no Telegram, no fallback and no retry.">
              <Select name="with" defaultValue="">
                <option value="">{email.fallback ? `The usual way: ${providerName[email.primary!]}, then ${providerName[email.fallback]}` : `The usual way${email.primary ? `: ${providerName[email.primary]}` : ""}`}</option>
                {providers.map((p) => <option key={p} value={p}>Only {providerName[p]}</option>)}
              </Select>
            </Field>
          </FormDialog>
        }>
          {sent.length ? (
            <ul className="divide-y divide-line">
              {sent.map((n) => {
                const look = SENT[n.status];
                return (
                  <li key={n.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="type-label">{eventName(n.type)}</p>
                      <p className="type-hint wrap-anywhere text-muted">{n.channel === "telegram" ? "Telegram" : "Email"} to <span className={n.channel === "telegram" ? "num" : undefined}>{n.recipient}</span>{n.provider && ` with ${providerName[n.provider]}`}</p>
                      {n.status === "sent" && n.failures?.map((f) => <p key={f.provider} className="type-hint mt-1 wrap-anywhere text-warn-text">{providerName[f.provider]} failed: {f.error}</p>)}
                      {n.bundled && <p className="type-hint mt-1 text-hint">In the summary after the quiet hours</p>}
                      {n.status === "pending" && n.heldUntil && <p className="type-hint mt-1 text-hint">Waits for the end of the quiet hours</p>}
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
    </SettingsFrame>
  );
}
