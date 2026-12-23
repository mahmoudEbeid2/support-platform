"use server";

import { redirect } from "next/navigation";
import type { z } from "zod";
import { formFields, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { archiveClient, saveClient, type clientInput } from "./service";

export async function saveClientAction(clientId: string | null, _: FormState, fd: FormData) {
  return mutate(async () => {
    const client = await saveClient(await requireUser(), clientId, formFields(fd) as z.input<typeof clientInput>);
    if (!clientId) redirect(`/clients/${client.id}`);
  });
}

export async function archiveClientAction(clientId: string) {
  return mutate(async () => {
    await archiveClient(await requireUser(), clientId);
    redirect("/clients");
  });
}
