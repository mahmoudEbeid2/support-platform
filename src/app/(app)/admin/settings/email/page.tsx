import { CircleCheck, CircleOff } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { type EmailProvider, providerName } from "@/core/notifications/email/config";
import { emailSettings, spamSettings } from "@/core/settings/sending";
import { setPrimaryAction } from "@/core/settings/sending-actions";
import { ActionButton } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Card, Notice } from "@/ui/kit";
import { LastTries, VaultLocked } from "../sending-parts";
import { SettingsFrame } from "../settings-frame";
import { SpamCards } from "./spam-cards";
import { ResendForm, SmtpForm, TestEmail } from "./provider-forms";

export const metadata: Metadata = { title: "Email settings" };

export default async function EmailSettingsPage() {
  const user = await requirePage("settings.email");
  const [s, spam] = await Promise.all([emailSettings(user), spamSettings(user)]);
  const { timezone } = user.workspace;
  const time = (at: Date | null) => at && <RelativeTime date={at} exact={formatDate(at, timezone)} />;
  const first = s.primary && s[s.primary];
  const card = (p: EmailProvider) => {
    const { missing, sentAt, failed, failing } = s[p];
    const ready = !missing.length;
    return (
      <Card
        key={p}
        title={<span className="flex flex-wrap items-center gap-2">{providerName[p]} {!ready ? <Badge tone="off" icon={CircleOff}>Not set up</Badge> : s.primary === p ? <Badge tone="ok" icon={CircleCheck}>Sends first</Badge> : <Badge>Takes over when the other fails</Badge>}</span>}
        hint={ready ? undefined : `Still needed: ${missing.join(", ")}`}
        actions={ready && s.primary !== p && <ActionButton action={setPrimaryAction.bind(null, p)} done={`${providerName[p]} sends first now.`}>Send with this first</ActionButton>}
      >
        <div className="space-y-4">
          <LastTries sent={time(sentAt)} failed={failed && time(failed.at)} failing={failing} plain={failed?.plain ?? null} error={failed?.error ?? null} />
          {p === "smtp" ? <SmtpForm fields={s.smtp.fields} secret={s.smtp.secret} locked={s.locked !== null} /> : <ResendForm fields={s.resend.fields} secret={s.resend.secret} locked={s.locked !== null} />}
          {ready && <div className="border-t border-line pt-4"><TestEmail provider={p} me={user.email} /></div>}
        </div>
      </Card>
    );
  };
  return (
    <SettingsFrame user={user} here="/admin/settings/email" title="Email" sub="Who sends our emails. When the first one fails, the other one sends.">
      {s.locked && <VaultLocked problem={s.locked} />}
      {!s.primary && !user.isOwner && <Notice tone="warn" title="Emails can't be sent yet">Fill in one of the two. Until then, news only shows up in the app.</Notice>}
      {s.primary && first?.failing && first.failed?.sentWith && (
        <Notice tone="warn" title={`${providerName[s.primary]} failed the last time, sent with ${providerName[first.failed.sentWith]}`}>{first.failed.plain ?? first.failed.error}</Notice>
      )}
      {s.ignored && <Notice tone="warn">{s.chosen ? <>You chose {providerName[s.chosen]} to send first</> : <>EMAIL_PROVIDER in the server env is “{s.ignored}”</>}, but that provider isn&apos;t fully set up.</Notice>}
      {card("smtp")}
      {card("resend")}
      <SpamCards settings={spam} />
      <p className="type-hint text-hint">Empty fields use the value of the server env, if there is one. Changes work within 10 seconds, without a restart.</p>
    </SettingsFrame>
  );
}
