import { describe, expect, it } from "vitest";
import { describeCron, nextRun } from "@/core/jobs/cron";
import { jobDefs } from "@/registry";

describe("nextRun", () => {
  // Thursday, 24 December 2026.
  it.each([
    ["*/5 * * * *", "UTC", "2026-12-24T10:02:30Z", "2026-12-24T10:05:00Z"],
    ["*/5 * * * *", "UTC", "2026-12-24T10:05:00Z", "2026-12-24T10:10:00Z"],
    ["10 * * * *", "UTC", "2026-12-24T10:10:01Z", "2026-12-24T11:10:00Z"],
    ["10 * * * *", "Asia/Kolkata", "2026-12-24T10:00:00Z", "2026-12-24T10:40:00Z"],
    ["20 4 * * *", "Europe/Istanbul", "2026-12-24T10:00:00Z", "2026-12-25T01:20:00Z"],
    ["0 9-17/4 * * 1-5", "UTC", "2026-12-25T17:30:00Z", "2026-12-28T09:00:00Z"],
    ["0,30 8 1 1 *", "UTC", "2026-12-31T00:00:00Z", "2027-01-01T08:00:00Z"],
    // The clocks change: 02:30 doesn't exist on 28 March 2027 in Berlin.
    ["30 2 * * *", "Europe/Berlin", "2027-03-28T00:00:00Z", "2027-03-29T00:30:00Z"],
  ])("%s in %s after %s", (cron, tz, now, next) => expect(nextRun(cron, tz, new Date(now))?.toISOString()).toBe(new Date(next).toISOString()));

  it("knows nothing about a broken or far away schedule", () => {
    expect(nextRun("nonsense", "UTC", new Date())).toBeNull();
    expect(nextRun("0 0 1 6 *", "UTC", new Date("2026-12-24T00:00:00Z"))).toBeNull();
  });

  it("understands the schedule of every job", () => {
    for (const job of jobDefs.values()) {
      if (job.cron) expect(nextRun(job.cron, "Europe/Istanbul", new Date()), job.key).not.toBeNull();
      else expect(job.when, job.key).toBeTruthy();
    }
  });
});

it.each([
  ["*/5 * * * *", "Every 5 minutes"],
  ["* * * * *", "Every minute"],
  ["0 * * * *", "Every hour"],
  ["10 * * * *", "Every hour, 10 min past"],
  ["30 3 * * *", "Daily at 3:30 am"],
  ["5 0 * * *", "Daily at 12:05 am"],
  ["0 12 * * *", "Daily at 12:00 pm"],
  ["0 9 * * 1", "Every Monday at 9:00 am"],
  ["0 9 1 * *", "0 9 1 * *"],
  ["0 9-17 * * *", "0 9-17 * * *"],
])("describeCron says %s in words", (cron, words) => expect(describeCron(cron)).toBe(words));
