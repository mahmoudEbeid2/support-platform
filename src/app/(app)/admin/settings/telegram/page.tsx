import { CircleCheck, CircleOff } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { telegramSettings } from "@/core/settings/sending";
import { saveTelegramAction, testTelegramGroupAction } from "@/core/settings/sending-actions";
import { ActionButton, SettingsForm } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Card, Field, Input } from "@/ui/kit";
import { LastTries, SecretField, VaultLocked } from "../sending-parts";
import { SettingsFrame } from "../settings-frame";

export const metadata: Metadata = { title: "Telegram settings" };

export default async function TelegramSettingsPage() {
  const user = await requirePage("settings.email");
  const s = await telegramSettings(user);
  const time = (at: Date | null) => at && <RelativeTime date={at} exact={formatDate(at, user.workspace.timezone)} />;
  return (
    <SettingsFrame user={user} here="/admin/settings/telegram" title="Telegram" sub="The bot that sends our alerts to a group, and to people who connect it.">
      {s.locked && <VaultLocked problem={s.locked} />}
      <Card title={<span className="flex flex-wrap items-center gap-2">Bot {s.ready ? <Badge tone="ok" icon={CircleCheck}>On</Badge> : <Badge tone="off" icon={CircleOff}>Not set up</Badge>}</span>}>
        <div className="space-y-4">
          <LastTries sent={time(s.sentAt)} failed={s.failed && time(s.failed.at)} failing={s.failing} plain={s.failed?.plain ?? null} error={s.failed?.error ?? null} />
          <SettingsForm action={saveTelegramAction} submit="Save Telegram">
            <div className="grid gap-4 sm:grid-cols-2">
              <SecretField key={String(s.secret.changedAt)} label="Bot token" name="telegram_bot_token" view={s.secret} locked={s.locked !== null} hint="From @BotFather" />
              <Field label="Default group chat ID" hint="Add the bot to your group first. The ID usually starts with -100."><Input name="chatId" defaultValue={s.chatId} className="num" /></Field>
            </div>
            {s.secret.source && <p className="type-hint text-hint">With another bot, everyone who connected their own Telegram has to connect again.</p>}
          </SettingsForm>
          {s.ready && s.chatId && <div className="border-t border-line pt-4"><ActionButton action={testTelegramGroupAction}>Send test</ActionButton></div>}
        </div>
      </Card>
    </SettingsFrame>
  );
}
