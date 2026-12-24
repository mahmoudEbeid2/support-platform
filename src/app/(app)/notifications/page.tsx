import { Settings2 } from "lucide-react";
import type { Metadata } from "next";
import { requireUser } from "@/core/auth/session";
import { listInbox, PAGE_SHOWN } from "@/core/inbox/service";
import { LinkButton, PageHeader } from "@/ui/kit";
import { NewsList } from "./news-list";

export const metadata: Metadata = { title: "Notifications" };

export default async function NotificationsPage() {
  const user = await requireUser();
  const items = await listInbox(user);
  return (
    <>
      <PageHeader title="Notifications" sub="Everything that was sent to you in the app"><LinkButton href="/account#notifications" variant="secondary"><Settings2 /> What I hear about</LinkButton></PageHeader>
      <NewsList items={items} most={PAGE_SHOWN} />
    </>
  );
}
