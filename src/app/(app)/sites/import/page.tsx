import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { PageHeader } from "@/ui/kit";
import { ImportSites } from "./import-sites";

export const metadata: Metadata = { title: "Import sites" };

export default async function ImportPage() {
  await requirePage("core.sites.write", true);
  return (
    <>
      <PageHeader title="Import sites" sub="You see what will happen before anything is saved." />
      <ImportSites />
    </>
  );
}
