"use server";

import { errorMessage } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { isUuid } from "@/core/validation";
import { GENERAL } from "./constants";
import { deleteMessage, editMessage, markChannelRead, react, sendMessage, type MessageView } from "./service";

const site = (channel: string) => {
  if (channel === GENERAL) return null;
  if (!isUuid(channel)) throw new UserError("Channel not found.");
  return channel;
};
/** Without loading the page again: what changed comes with the live stream. */
async function quietly<T>(fn: () => Promise<T>): Promise<{ value?: T; error?: string }> {
  try {
    return { value: await fn() };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export async function sendAction(channel: string, message: { body: string; files: string[]; replyToId: string | null }): Promise<{ value?: MessageView; error?: string }> {
  return quietly(async () => sendMessage(await requireUser(), site(channel), message));
}
export async function editAction(id: string, body: string) {
  return quietly(async () => editMessage(await requireUser(), id, body));
}
export async function deleteAction(id: string) {
  return quietly(async () => deleteMessage(await requireUser(), id));
}
export async function reactAction(id: string, emoji: string) {
  return quietly(async () => react(await requireUser(), id, emoji));
}
export async function readAction(channel: string, seq: number) {
  return quietly(async () => markChannelRead(await requireUser(), site(channel), seq));
}
