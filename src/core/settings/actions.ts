"use server";

import { mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { sendTestAlert } from "@/core/notifications/service";
import { setModuleEnabled, updateWorkspaceSettings } from "./service";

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

export async function testAlertAction() {
  return mutate(async () => {
    await sendTestAlert(await requireUser());
    return "Queued. Reload in a few seconds to see the result.";
  });
}

export async function setModuleAction(module: string, enabled: boolean) {
  return mutate(async () => setModuleEnabled(await requireUser(), module, enabled === true));
}
