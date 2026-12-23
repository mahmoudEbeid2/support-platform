import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { isUuid } from "@/core/validation";
import { renewalOptions } from "@/modules/monitoring/renewals";
import { RenewalForm } from "@/modules/monitoring/ui/renewal-form";
import { PageHeader } from "@/ui/kit";

export const metadata: Metadata = { title: "Add renewal" };

export default async function NewRenewalPage({ searchParams }: PageProps<"/renewals/new">) {
  const user = await requirePage("monitoring.renewals.manage");
  const { site } = await searchParams;
  return (
    <>
      <PageHeader title="Add renewal" />
      <RenewalForm options={await renewalOptions(user)} siteId={typeof site === "string" && isUuid(site) ? site : undefined} />
    </>
  );
}
