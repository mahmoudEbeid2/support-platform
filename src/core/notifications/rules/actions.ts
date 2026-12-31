"use server";

import { errorMessage, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { uuid } from "@/core/validation";
import type { Channel, NewsCategory, TicketType } from "../categories";
import { deleteOverride, deleteRule, previewRecipients, resetRule, saveOverride, saveQuietHours, saveRule, setMute, switchRule } from "./service";

const list = (fd: FormData, key: string) => fd.getAll(key).map(String);
/** The pickers write their choice as JSON. The service checks it. */
const json = (fd: FormData, key: string) => {
  try {
    return JSON.parse(String(fd.get(key) ?? "[]"));
  } catch {
    return [];
  }
};

export async function saveRuleAction(id: string | null, _: FormState, fd: FormData) {
  const text = (key: string) => String(fd.get(key) ?? "");
  return mutate(async () => {
    await saveRule(await requireUser(), id === null ? null : uuid.parse(id), {
      name: text("name"), category: text("category") as NewsCategory, kinds: list(fd, "kind"), ticketTypes: list(fd, "ticketType") as TicketType[], minSeverity: (text("minSeverity") || "info") as "info", maxDays: text("maxDays"),
      targets: json(fd, "targets"), channels: list(fd, "channel") as Channel[], siteScope: text("siteScope") === "sites" ? "sites" : "all", siteIds: list(fd, "site"), enabled: text("enabled") !== "off",
      escalateMinutes: fd.get("escalate") ? text("escalateMinutes") || "30" : "", escalateTargets: json(fd, "escalateTargets"),
    });
    return "Rule saved.";
  });
}

export async function deleteRuleAction(id: string) {
  return mutate(async () => deleteRule(await requireUser(), uuid.parse(id)));
}

export async function resetRuleAction(id: string) {
  return mutate(async () => resetRule(await requireUser(), uuid.parse(id)));
}

export async function switchRuleAction(id: string, change: Parameters<typeof switchRule>[2]) {
  return mutate(async () => switchRule(await requireUser(), uuid.parse(id), change));
}

export async function saveOverrideAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    await saveOverride(await requireUser(), { siteId: String(fd.get("siteId") ?? ""), category: String(fd.get("category")) as NewsCategory, targets: json(fd, "targets") });
    return "Saved.";
  });
}

export async function deleteOverrideAction(id: string) {
  return mutate(async () => deleteOverride(await requireUser(), uuid.parse(id)));
}

export async function saveQuietAction(_: FormState, fd: FormData) {
  const on = fd.get("quiet") === "on";
  return mutate(async () => {
    await saveQuietHours(await requireUser(), on ? String(fd.get("from") ?? "") : "", on ? String(fd.get("to") ?? "") : "");
    return on ? "Quiet hours are on." : "Quiet hours are off.";
  });
}

export async function previewAction(input: Parameters<typeof previewRecipients>[1]): Promise<Awaited<ReturnType<typeof previewRecipients>> | { error: string }> {
  try {
    return await previewRecipients(await requireUser(), input);
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export async function setMuteAction(category: NewsCategory, channel: Channel, muted: boolean) {
  return mutate(async () => setMute(await requireUser(), category, channel, muted === true));
}
