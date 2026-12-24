"use server";

import type { z } from "zod";
import { formFields, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { uuid } from "@/core/validation";
import { deleteTeam, saveTeam, testTeamGroup, type teamInput } from "./service";

export async function saveTeamAction(id: string | null, _: FormState, fd: FormData) {
  return mutate(async () => {
    const input = { ...formFields(fd), members: fd.getAll("member").map(String), siteIds: fd.getAll("site").map(String) };
    await saveTeam(await requireUser(), id && uuid.parse(id), input as z.input<typeof teamInput>);
    return id ? "Team saved." : "Team added.";
  });
}

export async function deleteTeamAction(id: string) {
  return mutate(async () => {
    await deleteTeam(await requireUser(), uuid.parse(id));
    return "Team deleted.";
  });
}

export async function testTeamGroupAction(id: string) {
  return mutate(async () => {
    await testTeamGroup(await requireUser(), uuid.parse(id));
    return "Queued. It should be in the group in a few seconds.";
  });
}
