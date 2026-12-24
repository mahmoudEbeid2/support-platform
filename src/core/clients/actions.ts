"use server";

import type { z } from "zod";
import { formFields, mutate, redirectWith, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { archiveClient, saveClient, type clientInput } from "./service";

export async function saveClientAction(clientId: string | null, _: FormState, fd: FormData) {
  return mutate(async () => {
    const client = await saveClient(await requireUser(), clientId, formFields(fd) as z.input<typeof clientInput>);
    if (!clientId) await redirectWith(`/clients/${client.id}`, "Client added.");
  });
}

export async function archiveClientAction(clientId: string) {
  return mutate(async () => {
    await archiveClient(await requireUser(), clientId);
    await redirectWith("/clients", "Client archived.");
  });
}
