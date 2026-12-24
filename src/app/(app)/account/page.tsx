import type { Metadata } from "next";
import { requireUser } from "@/core/auth/session";
import { listMutes } from "@/core/notifications/rules/service";
import { telegramStatus } from "@/core/telegram/service";
import { PageHeader } from "@/ui/kit";
import { PreferencesCard } from "./preferences-card";
import { TelegramCard } from "./telegram-card";

export const metadata: Metadata = { title: "Your account" };

export default async function AccountPage() {
  const user = await requireUser();
  const [telegram, mutes] = await Promise.all([telegramStatus(user), listMutes(user)]);
  return (
    <>
      <PageHeader title="Your account" sub={`${user.email} · ${user.role.name}`} />
      <div className="max-w-3xl space-y-6">
        <div id="notifications" className="scroll-mt-20"><PreferencesCard items={mutes} /></div>
        <TelegramCard {...telegram} />
      </div>
    </>
  );
}
