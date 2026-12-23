"use server";

import { redirect } from "next/navigation";
import { mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { deleteRole, saveRole } from "./service";

export async function saveRoleAction(roleId: string | null, _: FormState, fd: FormData) {
  return mutate(async () => {
    const role = await saveRole(await requireUser(), roleId, {
      name: String(fd.get("name") ?? ""),
      siteScope: fd.get("siteScope") === "all" ? "all" : "assigned",
      permissions: fd.getAll("permission").map(String),
    });
    if (!roleId) redirect(`/admin/roles/${role.id}`);
  });
}

export async function deleteRoleAction(roleId: string) {
  return mutate(async () => {
    await deleteRole(await requireUser(), roleId);
    redirect("/admin/roles");
  });
}
