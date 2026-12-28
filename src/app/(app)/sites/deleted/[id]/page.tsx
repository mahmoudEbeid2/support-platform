import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import type { DeletionStatus } from "@/core/sites/constants";
import { getDeletion } from "@/core/sites/deletion/service";
import { isUuid } from "@/core/validation";
import { AutoRefresh } from "@/ui/auto-refresh";
import { Card, Details, LinkButton, Notice, PageHeader } from "@/ui/kit";
import { formatDate } from "@/ui/format";
import { Counts } from "../counts";

export const metadata: Metadata = { title: "Deleting a site" };

const NOW: Record<Exclude<DeletionStatus, "done" | "failed">, string> = {
  stopping: "Step 1 of 3: stopping the jobs of this site, and collecting its data.",
  backup: "Step 2 of 3: saving the backup. This can take a few minutes.",
  ready: "Step 3 of 3: deleting.",
};

/** How far a deletion is, and later where the backup is. It works on when nobody looks. */
export default async function DeletedSitePage({ params }: PageProps<"/sites/deleted/[id]">) {
  const user = await requirePage("core.sites.delete");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const d = await getDeletion(user, id).catch((err) => {
    if (err instanceof UserError) notFound();
    throw err;
  });
  return (
    <>
      <PageHeader title={d.domain} sub={d.status === "done" ? "This site was deleted permanently." : d.status === "failed" ? "This site was not deleted." : "This site is being deleted permanently."}>
        <LinkButton variant="secondary" href="/sites">All sites</LinkButton>
      </PageHeader>
      <div className="grid max-w-2xl grid-cols-1 gap-4">
        {d.status === "failed" ? (
          <>
            <Notice tone="error" title="Nothing was deleted">{d.error ?? "Something went wrong."}</Notice>
            <div><LinkButton href={`/sites/${d.siteId}/settings`}>Back to the site</LinkButton></div>
          </>
        ) : d.status === "done" ? (
          <>
            <Notice tone="ok" title="Deleted">{`Finished ${formatDate(d.doneAt!, user.workspace.timezone)}.`}</Notice>
            <Card title="Backup" hint="In the folder “backups” on the server.">
              <Details items={[["Database", <code key="d" className="wrap-anywhere">{d.fileName}.dump</code>], ["Data of this site", <code key="j" className="wrap-anywhere">{d.fileName}.json</code>]]} />
            </Card>
            <Card title="What was deleted"><Counts items={Object.entries(d.counts)} /></Card>
          </>
        ) : (
          <>
            <AutoRefresh seconds={3} />
            <Notice tone="warn" title="Under way">{NOW[d.status]}</Notice>
            <p className="type-hint text-muted">You can leave this page. Nothing is deleted before the backup is saved, and the activity log says when it is done.</p>
          </>
        )}
      </div>
    </>
  );
}
