"use server";

import type { z } from "zod";
import { formFields, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { setUserSites } from "@/core/sites/service";
import {
  inviteUser, resendInvitation, revokeInvitation, sendPasswordReset, setMemberStatus, updateMember, type inviteInput, type memberInput,
} from "./service";

export async function inviteAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    await inviteUser(await requireUser(), formFields(fd) as z.input<typeof inviteInput>);
    return "Invitation sent.";
  });
}

export async function resendInviteAction(id: string) {
  return mutate(async () => {
    await resendInvitation(await requireUser(), id);
    return "Sent again. The old link no longer works.";
  });
}

export async function revokeInviteAction(id: string) {
  return mutate(async () => revokeInvitation(await requireUser(), id));
}

export async function updateMemberAction(memberId: string, _: FormState, fd: FormData) {
  return mutate(async () => updateMember(await requireUser(), memberId, formFields(fd) as z.input<typeof memberInput>));
}

export async function setMemberStatusAction(memberId: string, status: "active" | "disabled") {
  return mutate(async () => setMemberStatus(await requireUser(), memberId, status === "active" ? "active" : "disabled"));
}

export async function sendResetAction(memberId: string) {
  return mutate(async () => {
    await sendPasswordReset(await requireUser(), memberId);
    return "Email sent.";
  });
}

export async function setUserSitesAction(userId: string, _: FormState, fd: FormData) {
  return mutate(async () => setUserSites(await requireUser(), userId, fd.getAll("site").map(String)));
}
