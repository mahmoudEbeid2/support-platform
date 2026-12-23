"use server";

import { mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { uuid } from "@/core/validation";
import { ackEvent } from "./inbox";

export async function ackEventAction(eventId: string) {
  return mutate(async () => ackEvent(await requireUser(), uuid.parse(eventId)));
}
