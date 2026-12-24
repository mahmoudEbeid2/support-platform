"use server";

import { errorMessage, mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { createTelegramLink, disconnectTelegram, testTelegram } from "./service";

export async function connectTelegramAction(): Promise<{ link?: string; error?: string }> {
  try {
    return { link: await createTelegramLink(await requireUser()) };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export async function disconnectTelegramAction() {
  return mutate(async () => disconnectTelegram(await requireUser()));
}

export async function testTelegramAction() {
  return mutate(async () => {
    await testTelegram(await requireUser());
    return "Queued. It should be in Telegram in a few seconds.";
  });
}
