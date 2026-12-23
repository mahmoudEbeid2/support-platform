import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { PageHeader } from "@/ui/kit";
import { permissionGroups } from "../groups";
import { RoleForm } from "../role-form";

export const metadata: Metadata = { title: "Add role" };

export default async function NewRolePage() {
  const user = await requirePage("core.roles.manage");
  return (
    <>
      <PageHeader title="Add role" />
      <RoleForm groups={permissionGroups(user)} />
    </>
  );
}
