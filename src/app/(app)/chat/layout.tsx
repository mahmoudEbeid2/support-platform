import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listChannels } from "@/modules/chat/service";
import { ChannelList } from "@/modules/chat/ui/channel-list";
import { ChatFrame } from "./chat-frame";

export const metadata: Metadata = { title: "Chat" };

export default async function ChatLayout({ children }: LayoutProps<"/chat">) {
  const user = await requirePage("chat.read");
  return <ChatFrame list={<ChannelList channels={await listChannels(user)} tz={user.workspace.timezone} />}>{children}</ChatFrame>;
}
