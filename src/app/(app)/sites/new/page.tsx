import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { PageHeader } from "@/ui/kit";
import { siteFormOptions } from "../form-options";
import { NewSite } from "./new-site";

export const metadata: Metadata = { title: "Add site" };

export default async function NewSitePage() {
  const user = await requirePage("core.sites.write", true);
  return (
    <>
      <PageHeader title="Add site" sub="Enter the domain first. We find the rest." />
      <NewSite {...(await siteFormOptions(user))} />
    </>
  );
}
