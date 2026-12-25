"use server";

import { headers } from "next/headers";
import { formFields, mutate, type FormState } from "@/core/actions";
import { confirmedNow } from "@/core/auth/confirm-cookie";
import { requireUser } from "@/core/auth/session";
import { addDevice, removeDevice, renameDevice, type deviceInput } from "./devices";
import { generatePushKeys, removePushKeys, savePushContact } from "./keys";
import { sendTestPush } from "./test-message";
import type { z } from "zod";

/* ---------- For oneself ---------- */

export async function addDeviceAction(device: z.input<typeof deviceInput>, touch: boolean) {
  return mutate(async () => {
    await addDevice(await requireUser(), device, { userAgent: (await headers()).get("user-agent") ?? "", touch: touch === true });
    return "Push is on for this device.";
  });
}

export async function renameDeviceAction(id: string, _: FormState, fd: FormData) {
  return mutate(async () => renameDevice(await requireUser(), id, String(fd.get("name") ?? "")));
}

export async function removeDeviceAction(id: string) {
  return mutate(async () => {
    await removeDevice(await requireUser(), id);
    return "Removed.";
  });
}

export async function testDeviceAction(id: string) {
  return mutate(async () => sendTestPush(await requireUser(), id));
}

/* ---------- For an Owner ---------- */

export async function generatePushKeysAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    await generatePushKeys(user, { subject: formFields(fd).subject }, await confirmedNow(user));
    return "Push is set up. Everyone can turn it on for their devices now.";
  });
}

export async function replacePushKeysAction() {
  return mutate(async () => {
    const user = await requireUser();
    await generatePushKeys(user, {}, await confirmedNow(user));
    return "New keys are in use.";
  });
}

export async function savePushContactAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    await savePushContact(user, formFields(fd).subject ?? "", await confirmedNow(user));
  });
}

export async function removePushKeysAction() {
  return mutate(async () => {
    const user = await requireUser();
    await removePushKeys(user, await confirmedNow(user));
    return "Removed.";
  });
}
