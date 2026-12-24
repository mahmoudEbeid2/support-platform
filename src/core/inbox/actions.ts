"use server";

import { mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { ackEvent } from "@/core/events/inbox";
import { uuid } from "@/core/validation";
import { markRead } from "./service";

export async function markReadAction(id: string) {
  return mutate(async () => markRead(await requireUser(), { id: uuid.parse(id) }));
}

/** When the thing itself was opened. */
export async function markSubjectReadAction(subjectId: string) {
  return mutate(async () => markRead(await requireUser(), { subjectId: uuid.parse(subjectId) }));
}

export async function markAllReadAction() {
  return mutate(async () => markRead(await requireUser(), "all"));
}

/** "I'm on it", from the notification itself. It is read then too. */
export async function takeAction(eventId: string) {
  return mutate(async () => {
    const user = await requireUser();
    const id = uuid.parse(eventId);
    await ackEvent(user, id);
    await markRead(user, { eventId: id });
    return "You're on it. Nobody else is reminded.";
  });
}
