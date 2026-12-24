import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listTickets, newTicketOptions } from "@/modules/tickets/service";
import { TicketsFrame } from "@/modules/tickets/ui/tickets-frame";
import { AutoRefresh } from "@/ui/auto-refresh";

export const metadata: Metadata = { title: "Tickets" };

export default async function TicketsLayout({ children }: LayoutProps<"/tickets">) {
  const user = await requirePage("tickets.read");
  const [tickets, options] = await Promise.all([listTickets(user), newTicketOptions(user)]);
  return (
    <>
      <AutoRefresh seconds={30} />
      <TicketsFrame tickets={tickets} tz={user.workspace.timezone} options={options}>{children}</TicketsFrame>
    </>
  );
}
