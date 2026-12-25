import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { isUuid } from "@/core/validation";
import { GENERAL } from "@/modules/chat/constants";
import { Crumb } from "@/ui/crumbs";
import { ChatScreen } from "../chat-screen";
import { loadChat } from "../load";

export const metadata: Metadata = { title: "Chat" };

export default async function ChannelPage({ params, searchParams }: PageProps<"/chat/[channel]">) {
  const [user, { channel }, { m }] = [await requirePage("chat.read"), await params, await searchParams];
  if (channel !== GENERAL && !isUuid(channel)) notFound();
  const chat = await loadChat(user, channel === GENERAL ? null : channel, m);
  return (
    <>
      <Crumb href={`/chat/${channel}`} name={chat.channel.name} />
      {/* Another link to the same channel starts at its own message. */}
      <ChatScreen key={`${channel} ${chat.at ?? ""}`} {...chat} />
    </>
  );
}
