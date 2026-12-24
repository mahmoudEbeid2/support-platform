"use server";

import { mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { EMAIL_PROVIDERS, type EmailProvider } from "@/core/notifications/email/config";
import { sendTestAlert } from "@/core/notifications/service";
import { setEmailProvider, setModuleEnabled, updateWorkspaceSettings } from "./service";

export async function saveSettingsAction(_: FormState, fd: FormData) {
  const text = (key: string) => String(fd.get(key) ?? "");
  return mutate(async () =>
    updateWorkspaceSettings(await requireUser(), {
      name: text("name"),
      timezone: text("timezone"),
      settings: { alertEmails: text("alertEmails").split(/[\s,;]+/).filter(Boolean), telegramChatId: text("telegramChatId") },
    }),
  );
}

export async function testAlertAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    await sendTestAlert(await requireUser(), EMAIL_PROVIDERS.find((p) => p === fd.get("with")));
    return "Queued. Reload in a few seconds to see the result.";
  });
}

export async function setProviderAction(provider: EmailProvider) {
  return mutate(async () => setEmailProvider(await requireUser(), provider));
}

export async function testProviderAction(provider: EmailProvider) {
  return mutate(async () => {
    if (!EMAIL_PROVIDERS.includes(provider)) return;
    await sendTestAlert(await requireUser(), provider);
    return "Queued. See under Latest alerts whether it arrived.";
  });
}

export async function setModuleAction(module: string, enabled: boolean) {
  return mutate(async () => setModuleEnabled(await requireUser(), module, enabled === true));
}
