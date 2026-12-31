"use server";

import { formFields, mutate, type FormState } from "@/core/actions";
import { confirmedNow } from "@/core/auth/confirm-cookie";
import { requireUser } from "@/core/auth/session";
import type { EmailProvider } from "@/core/notifications/email/config";
import { sendTestEmail, sendTestTelegram } from "@/core/notifications/service";
import { removeSecret, saveProvider, saveSeedInbox, saveSpamhausKey, saveTelegram, setPrimary, type SendingSecret } from "./sending";

export async function saveProviderAction(provider: EmailProvider, _: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    await saveProvider(user, provider === "smtp" ? "smtp" : "resend", formFields(fd), await confirmedNow(user));
  });
}

export async function setPrimaryAction(provider: EmailProvider) {
  return mutate(async () => {
    const user = await requireUser();
    await setPrimary(user, provider, await confirmedNow(user));
  });
}

export async function removeSecretAction(name: SendingSecret) {
  return mutate(async () => {
    const user = await requireUser();
    await removeSecret(user, name, await confirmedNow(user));
    return "Removed.";
  });
}

export async function saveTelegramAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    const { secret, chatId = "" } = formFields(fd);
    await saveTelegram(user, { secret, chatId }, await confirmedNow(user));
  });
}

export async function testEmailAction(provider: EmailProvider, _: FormState, fd: FormData) {
  return mutate(async () => sendTestEmail(await requireUser(), provider === "smtp" ? "smtp" : "resend", String(fd.get("to") ?? "")));
}

export async function testTelegramGroupAction() {
  return mutate(async () => sendTestTelegram(await requireUser()));
}

export async function saveSeedInboxAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    await saveSeedInbox(user, formFields(fd), await confirmedNow(user));
  });
}

export async function saveSpamhausKeyAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    await saveSpamhausKey(user, fd.get("secret"), await confirmedNow(user));
  });
}
