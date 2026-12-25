import type { Metadata } from "next";
import Link from "next/link";
import { requirePage } from "@/core/auth/session";
import { runJobAction, setJobPausedAction } from "@/core/jobs/actions";
import { describeCron } from "@/core/jobs/cron";
import { listJobs } from "@/core/jobs/service";
import { can, canEverywhere } from "@/core/permissions/can";
import { ActionButton } from "@/ui/form";
import { formatDate, formatDuration } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Numbers, PageHeader } from "@/ui/kit";
import { StatusBadge } from "@/ui/status";
import { Tooltip } from "@/ui/tooltip";
import { RunErrors, RunStatus } from "./status";

export const metadata: Metadata = { title: "Jobs" };

export default async function JobsPage() {
  const user = await requirePage("core.jobs.read");
  const { timezone } = user.workspace;
  const jobs = await listJobs(user);
  const [mayRun, mayPause] = [canEverywhere(user, "core.jobs.run"), can(user, "core.jobs.manage")];
  return (
    <>
      <PageHeader title="Jobs" sub={`What runs by itself in the background. The times are ${timezone} time.`} />
      <ul className="divide-y divide-line rounded-card border border-line bg-surface-1">
        {jobs.map((j) => (
          <li key={j.key} className="grid grid-cols-1 gap-x-6 gap-y-3 p-4 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto] xl:items-start">
            <div>
              <h2 className="type-label"><Link href={`/admin/jobs/${encodeURIComponent(j.key)}`} className="underline-offset-4 hover:underline">{j.label}</Link></h2>
              {j.cron ? <Tooltip tap content={<span className="num">{j.cron}</span>}><button type="button" className="mt-1 rounded-control text-start text-muted"><Numbers>{describeCron(j.cron)}</Numbers></button></Tooltip> : <p className="mt-1 text-muted">{j.when}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:max-xl:justify-self-end">
              {j.paused && <StatusBadge status="paused" />}
              {j.lastRun ? <RunStatus status={j.lastRun.status} /> : <span className="text-muted">Hasn&apos;t run yet</span>}
            </div>
            <div className="space-y-2 text-muted">
              {j.lastRun && (
                <p className="first-letter:uppercase">
                  <RelativeTime date={j.lastRun.startedAt} exact={formatDate(j.lastRun.startedAt, timezone)} />
                  {j.lastRun.durationMs !== null && <Numbers>{`, took ${formatDuration(j.lastRun.durationMs)}`}</Numbers>}
                </p>
              )}
              {!!j.lastRun?.errors.length && <RunErrors errors={j.lastRun.errors} />}
            </div>
            {j.cron && (mayRun || mayPause) && (
              <div className="flex flex-wrap gap-2 sm:max-xl:justify-self-end">
                {mayRun && <ActionButton action={runJobAction.bind(null, j.key, undefined)} done={`${j.label} will start in a moment.`}>Run now</ActionButton>}
                {mayPause && (j.paused
                  ? <ActionButton action={setJobPausedAction.bind(null, j.key, false)} done={`${j.label} runs again.`}>Resume</ActionButton>
                  : <ActionButton action={setJobPausedAction.bind(null, j.key, true)} done={`${j.label} is paused.`} confirm={`Pause ${j.label}? It stops running by itself until someone resumes it. Run now still works.`}>Pause</ActionButton>)}
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
