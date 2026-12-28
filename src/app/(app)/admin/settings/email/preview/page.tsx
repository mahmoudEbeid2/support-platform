import type { Metadata } from "next";
import { forbidden } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { previewEmails } from "@/core/notifications/preview";
import { SettingsFrame } from "../../settings-frame";
import { Preview } from "./preview";

export const metadata: Metadata = { title: "Email preview" };

export default async function EmailPreviewPage() {
  const user = await requirePage("settings.email");
  if (!user.isOwner) forbidden();
  return (
    <SettingsFrame user={user} here="/admin/settings/email/preview" title="Email preview" sub="Every email we send, with made-up news. Nothing here is real.">
      <Preview emails={previewEmails(user)} me={user.email} />
    </SettingsFrame>
  );
}
