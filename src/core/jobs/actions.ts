"use server";

import { mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { runJobNow, setJobPaused } from "./service";

export async function runJobAction(key: string, siteId?: string) {
  return mutate(async () => {
    await runJobNow(await requireUser(), key, siteId);
    return "Queued.";
  });
}

export async function setJobPausedAction(key: string, paused: boolean) {
  return mutate(async () => setJobPaused(await requireUser(), key, paused === true));
}
