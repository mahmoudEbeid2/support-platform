import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listChannels } from "@/modules/chat/service";
import { ChannelList } from "@/modules/chat/ui/channel-list";
import { LiveTickets } from "@/modules/tickets/ui/live-tickets";
import { OpenMarks } from "@/modules/tickets/ui/open-badges";
import { loadOpenTickets } from "../open-tickets";
import { ChatFrame } from "./chat-frame";

export const metadata: Metadata = { title: "Chat" };

export default async function ChatLayout({ children }: LayoutProps<"/chat">) {
  const user = await requirePage("chat.read");
  const [channels, open] = await Promise.all([listChannels(user), loadOpenTickets()]);
  const marks = open && Object.fromEntries(Object.entries(open).map(([id, o]) => [id, <OpenMarks key={id} open={o} />]));
  return <ChatFrame list={<><LiveTickets /><ChannelList channels={channels} tz={user.workspace.timezone} marks={marks ?? {}} /></>}>{children}</ChatFrame>;
}
