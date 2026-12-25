"use server";

import { mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { runJobNow } from "@/core/jobs/service";
import { can } from "@/core/permissions/can";
import type { Stage } from "@/core/sites/constants";
import { setSiteStage } from "@/core/sites/service";

export async function setSiteStageAction(siteId: string, stage: Stage) {
  return mutate(async () => {
    const user = await requireUser();
    await setSiteStage(user, siteId, stage);
    if (stage !== "live" || !can(user, "core.jobs.run", { siteId })) return;
    // So the new baselines are of this moment. If it can't be queued, the next run takes them.
    for (const job of ["monitoring.uptime", "monitoring.hourly", "monitoring.contacts"]) await runJobNow(user, job, siteId).catch((err) => console.error("go live", job, err));
  });
}
