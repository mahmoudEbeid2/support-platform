import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listTickets, newTicketOptions } from "@/modules/tickets/service";
import { LiveTickets } from "@/modules/tickets/ui/live-tickets";
import { TicketsFrame } from "@/modules/tickets/ui/tickets-frame";
import { AutoRefresh } from "@/ui/auto-refresh";

export const metadata: Metadata = { title: "Tickets" };

export default async function TicketsLayout({ children }: LayoutProps<"/tickets">) {
  const user = await requirePage("tickets.read");
  const [tickets, options] = await Promise.all([listTickets(user), newTicketOptions(user)]);
  return (
    <>
      <LiveTickets />
      {/* For when the live connection is lost. */}
      <AutoRefresh seconds={60} />
      <TicketsFrame tickets={tickets} tz={user.workspace.timezone} options={options}>{children}</TicketsFrame>
    </>
  );
}
