import { notFound } from "next/navigation";
import { cache } from "react";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { getSite } from "@/core/sites/service";
import { isUuid } from "@/core/validation";

/** Shared by the layout and the tabs of one request. */
export const loadSite = cache(async (id: string) => {
  const user = await requirePage("core.sites.read");
  if (!isUuid(id)) notFound();
  try {
    return { user, site: await getSite(user, id) };
  } catch (err) {
    if (err instanceof UserError) notFound();
    throw err;
  }
});
