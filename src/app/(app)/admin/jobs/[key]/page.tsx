import { Clock } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { describeCron, nextRun } from "@/core/jobs/cron";
import { getJobHistory } from "@/core/jobs/service";
import { Crumb } from "@/ui/crumbs";
import { formatDate, formatDuration } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Empty, Numbers, PageHeader, Table } from "@/ui/kit";
import { StatusBadge } from "@/ui/status";
import { RunErrors, RunStatus } from "../status";

export const metadata: Metadata = { title: "Job history" };

const by = (who: string) => (who === "schedule" ? "The schedule" : who);

export default async function JobPage({ params }: PageProps<"/admin/jobs/[key]">) {
  const user = await requirePage("core.jobs.read");
  const { timezone } = user.workspace;
  const { job, runs } = await getJobHistory(user, (await params).key).catch((err) => {
    if (err instanceof UserError) notFound();
    throw err;
  });
  const next = job.paused || !job.cron ? null : nextRun(job.cron, timezone, new Date());
  return (
    <>
      <Crumb href={`/admin/jobs/${job.key}`} name={job.label} />
      <PageHeader
        title={job.label}
        sub={<div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span><Numbers>{job.cron ? describeCron(job.cron) : job.when!}</Numbers></span>{job.paused && <StatusBadge status="paused" />}{next && <span><Numbers>{`Next run: ${formatDate(next, timezone)}`}</Numbers></span>}</div>}
      />
      {runs.length ? (
        <>
          <p className="type-hint mb-3 text-hint">The latest runs, <span className="num">50</span> at most</p>
          <Table head={["Started", "Status", { label: "Duration", className: "max-sm:hidden" }, { label: "Items", className: "max-md:hidden" }, { label: "Started by", className: "max-lg:hidden" }]}>
            {runs.map((r) => (
              <tr key={r.id}>
                <td><RelativeTime date={r.startedAt} exact={formatDate(r.startedAt, timezone)} /></td>
                <td className="space-y-2"><RunStatus status={r.status} />{r.errors.length > 0 && <RunErrors errors={r.errors} />}</td>
                <td className="whitespace-nowrap max-sm:hidden"><Numbers>{formatDuration(r.durationMs)}</Numbers></td>
                <td className="num max-md:hidden">{r.itemsProcessed}</td>
                <td className="wrap-anywhere max-lg:hidden">{by(r.triggeredBy)}</td>
              </tr>
            ))}
          </Table>
        </>
      ) : <Empty icon={Clock}>This job hasn&apos;t run yet.</Empty>}
    </>
  );
}
