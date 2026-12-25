"use server";

import { after } from "next/server";
import { mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { runJobNow } from "@/core/jobs/service";
import { can } from "@/core/permissions/can";
import type { Stage } from "@/core/sites/constants";
import { enqueueSoon } from "@/core/sites/onboarding/service";
import { setSiteStage } from "@/core/sites/service";

export async function setSiteStageAction(siteId: string, stage: Stage) {
  return mutate(async () => {
    const user = await requireUser();
    await setSiteStage(user, siteId, stage);
    if (stage !== "live") return;
    // So the new baselines are of this moment.
    after(() => enqueueSoon([siteId]));
    if (can(user, "core.jobs.run", { siteId })) await runJobNow(user, "monitoring.contacts", siteId).catch((err) => console.error("go live", err));
  });
}
