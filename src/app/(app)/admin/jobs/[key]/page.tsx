import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { getJobHistory } from "@/core/jobs/service";
import { Crumb } from "@/ui/crumbs";
import { formatDate, formatDuration } from "@/ui/format";
import { Empty, PageHeader, Table } from "@/ui/kit";
import { RunStatus } from "../status";

export const metadata: Metadata = { title: "Job history" };

export default async function JobPage({ params }: PageProps<"/admin/jobs/[key]">) {
  const user = await requirePage("core.jobs.read");
  const { job, runs } = await getJobHistory(user, (await params).key).catch((err) => {
    if (err instanceof UserError) notFound();
    throw err;
  });
  return (
    <>
      <Crumb href={`/admin/jobs/${job.key}`} name={job.label} />
      <PageHeader title={job.label} sub="The latest 50 runs." />
      {runs.length ? (
        <Table head={["Started", "Status", "Duration", "Items", "Started by", "Errors"]}>
          {runs.map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap">{formatDate(r.startedAt, user.workspace.timezone)}</td>
              <td><RunStatus status={r.status} /></td>
              <td>{formatDuration(r.durationMs)}</td>
              <td>{r.itemsProcessed}</td>
              <td>{r.triggeredBy}</td>
              <td>
                {r.errors.length ? (
                  <details>
                    <summary>{r.errors.length}</summary>
                    <ul className="mt-2 space-y-1 text-xs break-words">{r.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul>
                  </details>
                ) : 0}
              </td>
            </tr>
          ))}
        </Table>
      ) : <Empty>This job hasn&apos;t run yet.</Empty>}
    </>
  );
}
