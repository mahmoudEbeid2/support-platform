import { MessageCircle } from "lucide-react";
import { requirePage } from "@/core/auth/session";
import { listChannels } from "@/modules/chat/service";
import { messagePath } from "@/modules/chat/constants";
import { Empty } from "@/ui/kit";
import { OpenFirst } from "./open-first";

/** Opens a channel where there is room for one. A phone shows the list. */
export default async function ChatPage() {
  const { general, sites } = await listChannels(await requirePage("chat.read"));
  const first = general ? messagePath(null) : sites[0] ? messagePath(sites[0].id) : null;
  return (
    <>
      <h1 className="sr-only">Chat</h1>
      {first ? <OpenFirst href={first} /> : <Empty icon={MessageCircle}>There is no channel for you yet. Each site has its own.</Empty>}
    </>
  );
}
