import type { Metadata } from "next";
import Link from "next/link";
import { requirePage } from "@/core/auth/session";
import { runJobAction, setJobPausedAction } from "@/core/jobs/actions";
import { listJobs } from "@/core/jobs/service";
import { can, canEverywhere } from "@/core/permissions/can";
import { ActionButton } from "@/ui/form";
import { formatDate, formatDuration } from "@/ui/format";
import { Badge, PageHeader, Table, textLink } from "@/ui/kit";
import { RunStatus } from "./status";

export const metadata: Metadata = { title: "Jobs" };

export default async function JobsPage() {
  const user = await requirePage("core.jobs.read");
  const jobs = await listJobs(user);
  return (
    <>
      <PageHeader title="Jobs" sub={`Schedules run in ${user.workspace.timezone} time.`} />
      <Table head={["Job", "Schedule", "Last run", "Status", "Duration", "Errors", ""]}>
        {jobs.map((j) => (
          <tr key={j.key}>
            <td><Link href={`/admin/jobs/${encodeURIComponent(j.key)}`} className={textLink}>{j.label}</Link></td>
            <td className="whitespace-nowrap"><code>{j.cron}</code></td>
            <td className="whitespace-nowrap">{j.lastRun ? formatDate(j.lastRun.startedAt, user.workspace.timezone) : "Never"}</td>
            <td><div className="flex gap-1">{j.lastRun && <RunStatus status={j.lastRun.status} />}{j.paused && <Badge tone="warn">paused</Badge>}</div></td>
            <td className="whitespace-nowrap">{formatDuration(j.lastRun?.durationMs ?? null)}</td>
            <td>{j.lastRun?.errors.length ?? 0}</td>
            <td>
              <div className="flex flex-wrap gap-2">
                {canEverywhere(user, "core.jobs.run") && <ActionButton action={runJobAction.bind(null, j.key, undefined)} showOk>Run now</ActionButton>}
                {can(user, "core.jobs.manage") && <ActionButton action={setJobPausedAction.bind(null, j.key, !j.paused)}>{j.paused ? "Resume" : "Pause"}</ActionButton>}
              </div>
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}
