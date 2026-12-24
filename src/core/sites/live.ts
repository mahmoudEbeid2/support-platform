import { eq } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { lifecycleOf } from "./constants";
import { sites } from "./schema";

export async function isLive(ex: Executor, siteId: string) {
  const [site] = await ex.select({ stage: sites.stage, status: sites.status, archivedAt: sites.archivedAt }).from(sites).where(eq(sites.id, siteId));
  return !!site && lifecycleOf(site) === "live";
}
