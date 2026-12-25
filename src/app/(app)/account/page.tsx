import type { Metadata } from "next";
import { requireUser } from "@/core/auth/session";
import { listMutes } from "@/core/notifications/rules/service";
import { vaultProblem } from "@/core/secrets/crypto";
import { telegramStatus } from "@/core/telegram/service";
import { twoFactorStatus } from "@/core/two-factor/service";
import { PageHeader } from "@/ui/kit";
import { PreferencesCard } from "./preferences-card";
import { TelegramCard } from "./telegram-card";
import { TwoFactorCard } from "./two-factor-card";

export const metadata: Metadata = { title: "Your account" };

export default async function AccountPage() {
  const user = await requireUser();
  const [telegram, mutes, second] = await Promise.all([telegramStatus(user), listMutes(user), twoFactorStatus(user)]);
  return (
    <>
      <PageHeader title="Your account" sub={`${user.email} · ${user.role.name}`} />
      <div className="max-w-3xl space-y-6">
        <div id="notifications" className="scroll-mt-20"><PreferencesCard items={mutes} /></div>
        <div id="2fa" className="scroll-mt-20"><TwoFactorCard on={second.onSince !== null} codesLeft={second.codesLeft} required={second.required} ready={vaultProblem() === null} /></div>
        <TelegramCard {...telegram} />
      </div>
    </>
  );
}
