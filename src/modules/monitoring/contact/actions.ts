"use server";

import { errorMessage, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { runJobNow } from "@/core/jobs/service";
import { can, type CurrentUser } from "@/core/permissions/can";
import { acceptValue, ignoreValue, saveContactInfo, stopIgnoring, suggestContactInfo, type Suggested } from "./service";

const lines = (v: FormDataEntryValue | null) => String(v ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

async function readPages(user: CurrentUser, siteId: string) {
  if (!can(user, "core.jobs.run", { siteId })) return false;
  // Queued already is as good.
  return runJobNow(user, "monitoring.contacts", siteId).then(() => true, (err) => /already/.test(String(err?.message)));
}

export async function saveContactInfoAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    const judged = await saveContactInfo(user, siteId, {
      email: String(fd.get("email") ?? "").split(/[\s,;]+/).filter(Boolean), phone: lines(fd.get("phone")), whatsapp: lines(fd.get("whatsapp")),
      address: lines(fd.get("address")).join(" ").trim() ? [lines(fd.get("address")).join(" ")] : [], social: lines(fd.get("social")),
    });
    if (judged) return "Saved. The pages were compared with it again.";
    return (await readPages(user, siteId)) ? "Saved. We are reading the pages now, it takes a few minutes." : "Saved. The pages are read once a day, at night.";
  });
}
export const ignoreValueAction = async (siteId: string, id: string) => mutate(async () => { await ignoreValue(await requireUser(), siteId, id); return "Ignored. It is fine on this site now."; });
export const stopIgnoringAction = async (siteId: string, id: string) => mutate(async () => { await stopIgnoring(await requireUser(), siteId, id); return "It counts again."; });
export const acceptValueAction = async (siteId: string, id: string, _: FormState, fd: FormData) => mutate(async () => { await acceptValue(await requireUser(), siteId, id, String(fd.get("replace") ?? "") || null); return "The contact info is updated."; });

export async function suggestContactInfoAction(siteId: string): Promise<{ value?: Suggested; error?: string }> {
  try {
    return { value: await suggestContactInfo(await requireUser(), siteId) };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}
