import { Plus, Ticket } from "lucide-react";
import { listTickets, newTicketOptions } from "@/modules/tickets/service";
import { LiveTickets } from "@/modules/tickets/ui/live-tickets";
import { NewTicketDialog } from "@/modules/tickets/ui/new-ticket";
import { TicketItem } from "@/modules/tickets/ui/ticket-list";
import { Button, Empty, Numbers } from "@/ui/kit";
import { Question } from "@/ui/question";
import { loadTab } from "../load";

export default async function SiteTicketsPage({ params }: PageProps<"/sites/[id]/tickets">) {
  const { user, site, tz, may } = await loadTab((await params).id, "tickets.read");
  const [tickets, options] = await Promise.all([listTickets(user, { siteId: site.id }), may("tickets.create") && !site.archivedAt ? newTicketOptions(user) : null]);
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
      <LiveTickets />
      <Question
        question="What was asked for this site?" tone={mine ? "warn" : open.length ? "neutral" : "ok"}
        answer={open.length ? `${open.length} open ticket${open.length === 1 ? "" : "s"}` : "Nothing is open"}
        hint={open.length > 0 && <Numbers>{mine ? `${mine} waiting on you` : "None is waiting on you"}</Numbers>}
      >
        {options && <NewTicketDialog options={options} siteId={site.id} trigger={<Button><Plus /> New ticket</Button>} />}
      </Question>
      {tickets.length ? <>{list("Open", open)}{list("Done", done)}</> : <Empty icon={Ticket}>No ticket was opened for this site yet.</Empty>}
    </div>
  );
}
