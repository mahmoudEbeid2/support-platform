import { describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { workerHeartbeats } from "@/core/jobs/schema";
import { getLiveStatus, setJobPaused } from "@/core/jobs/service";
import { jobDefs } from "@/registry";
import { setupWorkspace, unique } from "./helpers";

const beat = async (at: Date) => {
  await db.update(workerHeartbeats).set({ lastSeenAt: at });
  await db.insert(workerHeartbeats).values({ workerId: unique("worker"), lastSeenAt: at, startedAt: at });
};

describe("live status", () => {
  it("counts down to the next check, and ignores paused jobs", async () => {
    const ws = await setupWorkspace();
    const owner = (await ws.add("owner")).ctx;
    await beat(new Date());
    const live = await getLiveStatus(owner);
    expect(live?.running).toBe(true);
    expect(live!.nextIn).toBeGreaterThan(0);
    expect(live!.nextIn).toBeLessThanOrEqual(5 * 60_000);

    for (const job of jobDefs.values()) if (job.perSite) await setJobPaused(owner, job.key, true);
    expect(await getLiveStatus(owner)).toEqual({ running: true, nextIn: null });
  });

  it("says that the worker stopped only to people who may see the jobs", async () => {
    const ws = await setupWorkspace();
    const [owner, client] = [(await ws.add("owner")).ctx, (await ws.add("client")).ctx];
    await beat(new Date());
    expect((await getLiveStatus(client))?.running).toBe(true);
    await beat(new Date(Date.now() - 10 * 60_000));
    expect((await getLiveStatus(owner))?.running).toBe(false);
    expect(await getLiveStatus(client)).toBeNull();
  });
});
