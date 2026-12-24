import { CircleCheck, CircleX } from "lucide-react";
import { notFound } from "next/navigation";
import { ackEventAction } from "@/core/events/actions";
import { UserError } from "@/core/errors";
import { can } from "@/core/permissions/can";
import { placeOf } from "@/modules/monitoring/problem-info";
import { getProblem } from "@/modules/monitoring/problem-page";
import { WhoIsOnIt } from "@/modules/monitoring/ui/problems";
import { ticketsOfEvents } from "@/modules/tickets/auto";
import { ticketPath } from "@/modules/tickets/constants";
import { formatDate, shortDuration } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Card, LinkButton } from "@/ui/kit";
import { PageFindings } from "@/ui/page-findings";
import { loadSummary, loadTab } from "../../load";

export default async function ProblemPage({ params }: PageProps<"/sites/[id]/problems/[problem]">) {
  const { id, problem } = await params;
  const { user, site, tz } = await loadTab(id);
  const p = await getProblem(user, site.id, problem).catch((err) => {
    if (err instanceof UserError) notFound();
    throw err;
  });
  const summary = await loadSummary(site.id);
  // Its alert, while it is open.
  const alert = p.resolvedAt ? undefined : summary?.problems.find((x) => x.kind === p.kind);
  const ticket = alert && can(user, "tickets.read", { siteId: site.id }) ? (await ticketsOfEvents(user.workspace.id, [alert.id]))[alert.id] : undefined;
  const place = placeOf({ type: "monitoring.check_failing", payload: { check: p.kind }, siteId: site.id });
  return (
    <div className="max-w-4xl space-y-4">
      <Card
        title={p.title}
        hint={<>Started <RelativeTime date={p.startedAt} exact={formatDate(p.startedAt, tz)} />{p.resolvedAt && ` and lasted ${shortDuration(p.resolvedAt.getTime() - p.startedAt.getTime())}`}</>}
        actions={p.falseAlarm ? <Badge tone="off">False alarm</Badge> : p.resolvedAt ? <Badge tone="ok" icon={CircleCheck}>Solved</Badge> : <Badge tone={alert?.tone ?? "warn"} icon={CircleX}>Open</Badge>}
      >
        <p className="wrap-anywhere text-fg-2">{p.cause}</p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {alert && <WhoIsOnIt problem={alert} ack={ackEventAction} />}
          {ticket && <LinkButton href={ticketPath(ticket)} variant="secondary">Ticket #{ticket}</LinkButton>}
          <LinkButton href={alert?.change ?? place.href} variant="ghost">{alert?.change ? "See what changed" : `Open ${place.label}`}</LinkButton>
        </div>
      </Card>
      {p.pages.length > 0 && (
        <Card title={p.total === 1 ? "The page" : `${p.total.toLocaleString("en")} pages`} hint={p.resolvedAt ? "What we found while it was open" : "What we found the last time we looked"}>
          <PageFindings pages={p.pages} />
          {p.total > p.pages.length && <p className="type-hint mt-3 text-hint">Showing the first <span className="num">{p.pages.length}</span>.</p>}
        </Card>
      )}
    </div>
  );
}
