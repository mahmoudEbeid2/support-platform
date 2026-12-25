import type { LiveSources } from "@/core/live/stream";
import { can } from "@/core/permissions/can";
import { mayDo } from "./access";
import { channelKey } from "./constants";
import { changesAfter, currentRev, unreadByChannel } from "./service";

/** What the chat sends to an open page. */
export const chatLive: Omit<LiveSources, "about"> & { typing: LiveSources["about"] } = {
  isTeam: (user) => can(user, "chat.read"),
  cursor: currentRev,
  async changes(user, after) {
    const { cursor, messages, reset } = await changesAfter(user, after);
    return { cursor, reset, events: messages.map((m) => ({ event: "chat", data: m, id: m.rev })) };
  },
  unread: unreadByChannel,
  typing: (user, s) => (s.t === "typing" && mayDo(user, "read", s.site) ? { event: "typing", data: { channel: channelKey(s.site), id: s.u, name: s.name } } : null),
};
