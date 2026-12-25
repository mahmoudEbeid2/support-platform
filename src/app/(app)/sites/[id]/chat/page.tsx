import { MessageCircle } from "lucide-react";
import { Empty } from "@/ui/kit";
import { ChatScreen } from "../../../chat/chat-screen";
import { loadChat } from "../../../chat/load";
import { loadTab } from "../load";

export default async function SiteChatPage({ params, searchParams }: PageProps<"/sites/[id]/chat">) {
  const { user, site } = await loadTab((await params).id, "chat.read");
  if (site.archivedAt) return <Empty icon={MessageCircle}>The channel is closed while the site is archived. Restore the site to read it.</Empty>;
  const chat = await loadChat(user, site.id, (await searchParams).m);
  return <div className="h-[calc(100dvh-8rem)] min-h-80 max-h-[48rem]"><ChatScreen key={`${site.id} ${chat.at ?? ""}`} {...chat} embedded /></div>;
}
