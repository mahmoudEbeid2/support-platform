import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { inboxItems } from "@/core/inbox/schema";
import { tellAll } from "@/core/modules/hooks";
import type { ModuleHooks, SiteData } from "@/core/modules/types";
import { takeTicket } from "./auto";
import { ticketAttachments, ticketComments, ticketEvents, ticketLinks, tickets, ticketWatchers } from "./schema";

const siteData: SiteData = {
  rows({ id }) {
    const ours = db.select({ id: tickets.id }).from(tickets).where(eq(tickets.siteId, id));
    const replies = db.select({ id: ticketComments.id }).from(ticketComments).where(inArray(ticketComments.ticketId, ours));
    return [
      // Written while the ticket was about another site, or about none.
      { table: inboxItems, where: inArray(inboxItems.subjectId, ours), what: "Notifications" },
      { table: ticketWatchers, where: inArray(ticketWatchers.ticketId, ours) },
      { table: ticketEvents, where: inArray(ticketEvents.ticketId, ours) },
      { table: ticketLinks, where: inArray(ticketLinks.ticketId, ours) },
      { table: ticketAttachments, where: or(inArray(ticketAttachments.ticketId, ours), inArray(ticketAttachments.commentId, replies))!, what: "Ticket files", files: ticketAttachments.storageKey },
      { table: ticketComments, where: inArray(ticketComments.ticketId, ours), what: "Ticket replies" },
      { table: tickets, where: eq(tickets.siteId, id), what: "Tickets" },
    ];
  },
  async unlink(tx, { id, workspaceId }) {
    const ours = tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.siteId, id));
    const others = or(isNull(tickets.siteId), ne(tickets.siteId, id));
    await tx.update(tickets).set({ previousTicketId: null }).where(and(others, inArray(tickets.previousTicketId, ours)));
    await tx.update(tickets).set({ sourceEventId: null }).where(and(others, inArray(tickets.sourceEventId, tx.select({ id: events.id }).from(events).where(eq(events.siteId, id)))));
    // Links from other tickets to a message or a design of this site: the address has the site in it.
    await tx.delete(ticketLinks).where(and(eq(ticketLinks.workspaceId, workspaceId), sql`strpos(${ticketLinks.href}, ${id}) > 0`));
    const ids = (await ours).map((t) => t.id);
    if (ids.length) await tellAll("ticketsDeleted", tx, ids);
  },
};

export const ticketsHooks: ModuleHooks = { key: "tickets", siteData, eventAcked: (tx, user, event) => takeTicket(tx, user, event) };
