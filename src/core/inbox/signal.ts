import { inArray } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { signal } from "@/core/live/signal";
import { inboxItems } from "./schema";

/** The open tabs of these people ask for their news again. */
export async function tellInbox(ex: Executor, workspaceId: string, userIds: string[]) {
  for (const u of new Set(userIds)) await signal(ex, { w: workspaceId, t: "inbox", u });
}

/** Someone is on it, or it is solved: the alarm stops for everyone who was told. */
export async function tellOver(ex: Executor, workspaceId: string, eventIds: string[]) {
  if (!eventIds.length) return;
  const told = await ex.selectDistinct({ id: inboxItems.userId }).from(inboxItems).where(inArray(inboxItems.eventId, eventIds));
  await tellInbox(ex, workspaceId, told.map((t) => t.id));
}
