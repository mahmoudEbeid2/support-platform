"use server";

import { mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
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
