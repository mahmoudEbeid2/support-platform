import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { db } from "@/core/db/client";
import { recentNotifications } from "@/core/notifications/service";
import { saveSettingsAction, setModuleAction, testAlertAction } from "@/core/settings/actions";
import { getCoreSettings, getSettings, listModules } from "@/core/settings/service";
import type { MonitoringSettings } from "@/modules/monitoring/config";
import { MonitoringSettingsCard } from "@/modules/monitoring/ui/settings-form";
import { ActionButton, ActionForm } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Card, Field, Input, PageHeader, Select, Table, Textarea } from "@/ui/kit";

export const metadata: Metadata = { title: "Settings" };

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
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card title="Workspace and alerts">
          <ActionForm action={saveSettingsAction} submit="Save settings">
            <Field label="Workspace name"><Input name="name" defaultValue={name} maxLength={100} required /></Field>
            <Field label="Timezone" hint="Used for dates in the app and in alerts, and for job schedules.">
              <Select name="timezone" defaultValue={timezone}>{zones.map((z) => <option key={z}>{z}</option>)}</Select>
            </Field>
            <Field label="Alert emails" hint="One per line. Empty sends to every active Owner.">
              <Textarea name="alertEmails" rows={3} defaultValue={settings.alertEmails.join("\n")} />
            </Field>
            <Field label="Telegram chat ID" hint="Add the bot to your group, then enter the group's ID. It usually starts with -100.">
              <Input name="telegramChatId" defaultValue={settings.telegramChatId} />
            </Field>
          </ActionForm>
        </Card>
        <Card title="Modules">
          <ul className="space-y-3">
            {modules.map((m) => (
              <li key={m.key} className="flex items-center justify-between gap-3">
                <span>{m.name} <Badge tone={m.enabled ? "good" : "neutral"}>{m.enabled ? "on" : "off"}</Badge></span>
                <ActionButton action={setModuleAction.bind(null, m.key, !m.enabled)} confirm={m.enabled ? `Turn off ${m.name}? Its pages and jobs stop for everyone. Its data stays.` : undefined}>
                  {m.enabled ? "Turn off" : "Turn on"}
                </ActionButton>
              </li>
            ))}
          </ul>
        </Card>
        {monitoring && <MonitoringSettingsCard settings={monitoring} />}
        <Card title="Latest notifications" className="lg:col-span-2" actions={<ActionButton action={testAlertAction} showOk>Send test alert</ActionButton>}>
          {sent.length ? (
            <Table head={["When", "Event", "Channel", "Recipient", "Result"]}>
              {sent.map((n) => (
                <tr key={n.id}>
                  <td className="whitespace-nowrap">{formatDate(n.createdAt, timezone)}</td>
                  <td>{n.type}</td>
                  <td>{n.channel}</td>
                  <td>{n.recipient}</td>
                  <td>
                    <Badge tone={n.status === "sent" ? "good" : n.status === "failed" ? "bad" : "neutral"}>{n.status}</Badge>
                    {n.error && <div className="mt-1 text-xs text-danger">{n.error}</div>}
                  </td>
                </tr>
              ))}
            </Table>
          ) : <p className="text-muted">Nothing sent yet. Send a test alert to check both channels.</p>}
        </Card>
      </div>
    </>
  );
}
