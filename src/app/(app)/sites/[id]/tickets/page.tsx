import { Plus, Ticket } from "lucide-react";
import Link from "next/link";
import { TICKET_TYPES, TYPE_LABELS } from "@/modules/tickets/constants";
import { listTickets, newTicketOptions } from "@/modules/tickets/service";
import { NewTicketDialog } from "@/modules/tickets/ui/new-ticket";
import { TicketItem } from "@/modules/tickets/ui/ticket-list";
import { siteTicketsPath } from "@/modules/tickets/ui/open-badges";
import { chipStyle } from "@/ui/chip";
import { Button, Empty, Numbers } from "@/ui/kit";
import { Question } from "@/ui/question";
import { loadTab } from "../load";

export default async function SiteTicketsPage({ params, searchParams }: PageProps<"/sites/[id]/tickets">) {
  const { user, site, tz, may } = await loadTab((await params).id, "tickets.read");
  const [all, options] = await Promise.all([listTickets(user, { siteId: site.id }), may("tickets.create") && !site.archivedAt ? newTicketOptions(user) : null]);
  const wanted = (await searchParams).type;
  const type = TICKET_TYPES.find((t) => t === wanted);
  const types = TICKET_TYPES.filter((t) => t === type || all.some((x) => x.type === t));
  const tickets = all.filter((t) => !type || t.type === type);
  const [open, done] = [tickets.filter((t) => t.status !== "done"), tickets.filter((t) => t.status === "done")];
  const mine = open.filter((t) => t.mine.turn).length;
  const list = (title: string, items: typeof tickets) => items.length > 0 && (
    <section className="space-y-2">
      <h3 className="type-label text-muted">{title} <span className="num text-hint">{items.length}</span></h3>
      <ul className="overflow-hidden rounded-card border border-line bg-surface-1">{items.map((t) => <TicketItem key={t.id} ticket={t} tz={tz} hideSite />)}</ul>
    </section>
  );
  return (
    <div className="grid grid-cols-1 gap-4">
      <Question
        question="What was asked for this site?" tone={mine ? "warn" : open.length ? "neutral" : "ok"}
        answer={open.length ? `${open.length} open ${type ? `${TYPE_LABELS[type].toLowerCase()} ` : ""}ticket${open.length === 1 ? "" : "s"}` : "Nothing is open"}
        hint={open.length > 0 && <Numbers>{mine ? `${mine} waiting on you` : "None is waiting on you"}</Numbers>}
      >
        {options && <NewTicketDialog options={options} siteId={site.id} trigger={<Button><Plus /> New ticket</Button>} />}
      </Question>
      {(types.length > 1 || type) && (
        <nav aria-label="Type of ticket" className="flex flex-wrap gap-2">
          {[undefined, ...types].map((t) => (
            <Link key={t ?? "all"} href={siteTicketsPath(site.id, t)} replace scroll={false} aria-current={t === type ? "true" : undefined} className={chipStyle(t === type)}>
              {t ? TYPE_LABELS[t] : "All"} <span className="num text-hint">{all.filter((x) => x.status !== "done" && (!t || x.type === t)).length}</span>
            </Link>
          ))}
        </nav>
      )}
      {tickets.length ? <>{list("Open", open)}{list("Done", done)}</> : <Empty icon={Ticket}>{type ? "No ticket of this type was opened for this site." : "No ticket was opened for this site yet."}</Empty>}
    </div>
  );
}
