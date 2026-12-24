import type { Metadata } from "next";
import { requireUser } from "@/core/auth/session";
import { telegramStatus } from "@/core/telegram/service";
import { PageHeader } from "@/ui/kit";
import { TelegramCard } from "./telegram-card";

export const metadata: Metadata = { title: "Your account" };

export default async function AccountPage() {
  const user = await requireUser();
  const telegram = await telegramStatus(user);
  return (
    <>
      <PageHeader title="Your account" sub={`${user.email} · ${user.role.name}`} />
      <div className="max-w-3xl space-y-6">
        <TelegramCard {...telegram} />
      </div>
    </>
  );
}
