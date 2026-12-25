"use server";

import { mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { EMAIL_PROVIDERS } from "@/core/notifications/email/config";
import { sendTestAlert } from "@/core/notifications/service";
import { setModuleEnabled, setTwoFactorFor, updateWorkspaceSettings } from "./service";

export async function saveSettingsAction(_: FormState, fd: FormData) {
  const text = (key: string) => String(fd.get(key) ?? "");
  return mutate(async () =>
    updateWorkspaceSettings(await requireUser(), {
      name: text("name"),
      timezone: text("timezone"),
      settings: { alertEmails: text("alertEmails").split(/[\s,;]+/).filter(Boolean) },
    }),
  );
}

export async function saveTwoFactorForAction(_: FormState, fd: FormData) {
  return mutate(async () => setTwoFactorFor(await requireUser(), fd.get("twoFactorFor")));
}

export async function testAlertAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    await sendTestAlert(await requireUser(), EMAIL_PROVIDERS.find((p) => p === fd.get("with")));
    return "Queued. Reload in a few seconds to see the result.";
  });
}

export async function setModuleAction(module: string, enabled: boolean) {
  return mutate(async () => setModuleEnabled(await requireUser(), module, enabled === true));
}
