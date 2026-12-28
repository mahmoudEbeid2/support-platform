import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { runJobAction } from "@/core/jobs/actions";
import { can } from "@/core/permissions/can";
import { localDay } from "@/core/validation";
import { ReallyDown } from "@/modules/monitoring/ui/really-down";
import { getTicket } from "@/modules/tickets/service";
import { MarkRead } from "@/modules/tickets/ui/mark-read";
import { TicketDetails } from "@/modules/tickets/ui/ticket-view";
import { workOfTicket } from "@/modules/worklog/service";
import { WorkDialog } from "@/modules/worklog/ui/work-dialog";
import { minutesText } from "@/modules/worklog/words";
import { attachTicketAction, attachWhereAction, lookNowAction } from "../../sites/[id]/really-down";
import { Crumb } from "@/ui/crumbs";
import { formatDate } from "@/ui/format";
import { Button, Numbers, textLink } from "@/ui/kit";

const load = cache(async (number: string) => {
  const user = await requirePage("tickets.read");
  if (!/^\d{1,9}$/.test(number)) notFound();
  try {
    return { user, ticket: await getTicket(user, Number(number)) };
  } catch (err) {
    if (err instanceof UserError) notFound();
    throw err;
  }
});

export async function generateMetadata({ params }: PageProps<"/tickets/[number]">): Promise<Metadata> {
  const { ticket } = await load((await params).number);
  return { title: `#${ticket.number} ${ticket.title}` };
}

export default async function TicketPage({ params }: PageProps<"/tickets/[number]">) {
  const { user, ticket } = await load((await params).number);
  const { site } = ticket;
  const logs = site && user.enabledModules.has("worklog");
  const entry = logs && ticket.status === "done" ? await workOfTicket(user, ticket.id) : null;
  // The entry belongs to whoever worked on it, so others can't be asked for its details.
  const asks = !!logs && (can(user, "worklog.manage", { siteId: site.id }) || ((ticket.assignee?.id ?? user.id) === user.id && can(user, "worklog.write", { siteId: site.id })));
  const kind = ticket.type === "domain" ? "technical" : ticket.type;
  return (
    <>
      <Crumb href={`/tickets/${ticket.number}`} name={`#${ticket.number}`} />
      <MarkRead ticketId={ticket.id} unread={ticket.unread} />
      <TicketDetails ticket={ticket} me={user.id} tz={user.workspace.timezone}
        askTime={asks}
        tools={site && ticket.status !== "done" && can(user, "monitoring.reach", { siteId: site.id }) && (
          <ReallyDown
            siteId={site.id} from={ticket.number} keep={ticket.may.reply ? attachWhereAction.bind(null, site.id, ticket.number) : undefined} look={lookNowAction.bind(null, site.id, ticket.number)} attach={ticket.may.reply ? attachTicketAction.bind(null, site.id, ticket.number) : undefined}
            report={can(user, "core.jobs.run", { siteId: site.id }) ? runJobAction.bind(null, "monitoring.uptime", site.id) : undefined}
          />
        )}
        note={logs && ticket.status !== "done" && `When done, it's added to the site's work log as ${kind === "other" ? "other work" : `a ${kind} update`}.`}
        extra={entry && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-surface-1 px-4 py-3">
            <p className="text-fg-2"><Numbers>{`In the work log since ${formatDate(entry.doneAt, "UTC", false)}${entry.durationMinutes ? ` · ${minutesText(entry.durationMinutes)}` : ""}${entry.links.length ? ` · ${entry.links.length} link${entry.links.length === 1 ? "" : "s"}` : ""}`}</Numbers> · <Link href={`/sites/${entry.siteId}/work-log`} className={textLink}>Open the work log</Link></p>
            {entry.canEdit && (
              <WorkDialog
                siteId={entry.siteId} entry={entry} today={localDay(new Date(), user.workspace.timezone)} askFor="log"
                title="Done. How did it go?" description="It is in the work log of the site now. Add how long it took and links, or close this."
                trigger={<Button variant="secondary">{entry.durationMinutes || entry.links.length ? "Edit" : "Add time and links"}</Button>}
              />
            )}
          </div>
        )}
      />
    </>
  );
}
