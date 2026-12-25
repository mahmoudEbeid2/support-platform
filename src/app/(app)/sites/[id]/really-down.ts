"use server";

import { errorMessage, mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { can } from "@/core/permissions/can";
import { isItDown, openDown } from "@/modules/monitoring/reach/service";
import { resultLine } from "@/modules/monitoring/reach/words";
import type { LookAnswer } from "@/modules/monitoring/ui/really-down";
import { findTicket } from "@/modules/tickets/access";
import { attachToProblem, ticketsOfEvents } from "@/modules/tickets/auto";
import { addSystemNote } from "@/modules/tickets/service";

/** From the page of the site, or from a ticket about it, which then keeps the result. */
export async function lookNowAction(siteId: string, number: number | null): Promise<LookAnswer> {
  try {
    const user = await requireUser();
    const ticket = number === null ? null : await findTicket(db, user, number);
    if (ticket && ticket.siteId !== siteId) throw new UserError("This ticket is about another site.");
    const { fresh, ...answer } = await isItDown(user, siteId, { ticketId: ticket?.id });
    if (ticket && fresh) await addSystemNote(user, ticket.number, `**Is it really down?** ${resultLine(answer.result)}. Asked by ${user.name || user.email}.`);
    const of = answer.problem && can(user, "tickets.read", { siteId }) ? (await ticketsOfEvents(user.workspace.id, [answer.problem.id]))[answer.problem.id] : undefined;
    return { value: { ...answer, ticket: of ?? null } };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export async function attachTicketAction(siteId: string, number: number) {
  return mutate(async () => {
    const user = await requireUser();
    const problem = await openDown(siteId);
    if (!problem) throw new UserError("This problem is over.");
    return attachToProblem(user, number, problem.id);
  });
}
