"use server";

import { mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { sendSample } from "./audience";
import { sendPreview } from "./preview";

export async function sendSampleAction(key: string, siteId: string | null) {
  return mutate(async () => sendSample(await requireUser(), String(key), siteId === null ? null : String(siteId)));
}

export async function sendPreviewAction(key: string) {
  return mutate(async () => sendPreview(await requireUser(), String(key)));
}
