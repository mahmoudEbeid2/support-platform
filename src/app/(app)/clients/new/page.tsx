import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { PageHeader } from "@/ui/kit";
import { ClientForm } from "../client-form";

export const metadata: Metadata = { title: "Add client" };

export default async function NewClientPage() {
  await requirePage("core.clients.manage");
  return (
    <div className="max-w-xl">
      <PageHeader title="Add client" />
      <ClientForm />
    </div>
  );
}
