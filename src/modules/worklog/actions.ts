"use server";

import type { z } from "zod";
import { formFields, formJson, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { updateModuleSettings } from "@/core/settings/service";
import { uuid } from "@/core/validation";
import { deleteWork, logWork, saveSiteReminders, syncAllReminders, updateWork, type siteRemindersInput, type WorkInput } from "./service";

const readWork = (fd: FormData) => ({ ...formFields(fd), links: formJson(fd, "links") ?? [] }) as unknown as WorkInput; // Validated by `workInput`.

export async function logWorkAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    await logWork(await requireUser(), uuid.parse(siteId), readWork(fd));
    return "Logged.";
  });
}

export async function updateWorkAction(id: string, _: FormState, fd: FormData) {
  return mutate(async () => updateWork(await requireUser(), uuid.parse(id), readWork(fd)));
}

export async function deleteWorkAction(id: string) {
  return mutate(async () => {
    await deleteWork(await requireUser(), uuid.parse(id));
    return "Entry deleted.";
  });
}

export async function saveSiteRemindersAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => saveSiteReminders(await requireUser(), uuid.parse(siteId), formFields(fd) as z.input<typeof siteRemindersInput>));
}

export async function saveWorklogSettingsAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    await updateModuleSettings(user, "worklog", formFields(fd));
    await syncAllReminders(user.workspace.id);
  });
}
