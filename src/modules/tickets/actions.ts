"use server";

import type { z } from "zod";
import { formJson, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { updateModuleSettings } from "@/core/settings/service";
import { uuid } from "@/core/validation";
import { createTicket, deleteComment, replyToTicket, setWatcher, ticketChanges, updateTicket, type NewTicket } from "./service";

const number = (n: unknown) => (Number.isSafeInteger(n) ? (n as number) : -1);

/** Answers with the number of the new ticket. */
export async function createTicketAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const field = (name: string) => String(fd.get(name) ?? "");
    const input = { siteId: field("siteId"), type: field("type"), title: field("title"), description: field("description"), priority: field("priority"), dueAt: field("dueAt"), assigneeId: field("assigneeId"), labels: formJson(fd, "labels") ?? [], files: formJson(fd, "files") ?? [] };
    return String((await createTicket(await requireUser(), input as NewTicket)).number);
  });
}

export async function replyAction(ticket: number, body: string, files: string[], sendBack: boolean) {
  return mutate(async () => {
    await replyToTicket(await requireUser(), number(ticket), { body, files, sendBack });
    return sendBack ? "Sent back." : "Sent.";
  });
}

export async function updateTicketAction(ticket: number, changes: z.input<typeof ticketChanges>) {
  return mutate(async () => {
    await updateTicket(await requireUser(), number(ticket), changes);
  });
}

export async function setWatcherAction(ticket: number, userId: string, on: boolean) {
  return mutate(async () => setWatcher(await requireUser(), number(ticket), uuid.parse(userId), on));
}

export async function deleteCommentAction(ticket: number, commentId: string) {
  return mutate(async () => {
    await deleteComment(await requireUser(), number(ticket), uuid.parse(commentId));
    return "Reply deleted.";
  });
}

export async function saveTicketSettingsAction(_: FormState, fd: FormData) {
  return mutate(async () => updateModuleSettings(await requireUser(), "tickets", { autoSeverities: fd.getAll("autoSeverities").map(String) }));
}
