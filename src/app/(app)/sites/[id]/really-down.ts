"use server";

import { errorMessage, mutate } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { can } from "@/core/permissions/can";
import { isItDown, openDown } from "@/modules/monitoring/reach/service";
import { acceptSpread, checkDnsNow, getWhere } from "@/modules/monitoring/spread/service";
import { whereNote } from "@/modules/monitoring/spread/words";
import { formatDate } from "@/ui/format";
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
    const [{ fresh, ...answer }] = await Promise.all([
      isItDown(user, siteId, { ticketId: ticket?.id }),
      // Without it there is still an answer.
      checkDnsNow(user, siteId).catch((err: Error) => console.error("[dns spread]", err.message)),
    ]);
    const dns = can(user, "monitoring.read", { siteId }) ? (await getWhere(user, siteId)).dns : null;
    if (ticket && fresh) await addSystemNote(user, ticket.number, `**Is it really down?** ${resultLine(answer.result)}. Asked by ${user.name || user.email}.`);
    const of = answer.problem && can(user, "tickets.read", { siteId }) ? (await ticketsOfEvents(user.workspace.id, [answer.problem.id]))[answer.problem.id] : undefined;
    return { value: { ...answer, ticket: of ?? null, dns } };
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

/** DNS everywhere, and opening it from other countries when that is on. */
export async function checkWhereAction(siteId: string, more: boolean) {
  return mutate(async () => {
    const user = await requireUser();
    const { external } = await getWhere(user, siteId);
    await Promise.all([checkDnsNow(user, siteId, more === true), external && isItDown(user, siteId)]);
  });
}

export async function acceptSpreadAction(siteId: string) {
  return mutate(async () => acceptSpread(await requireUser(), siteId));
}

/** What we saved ourselves, never what the browser sends. */
export async function attachWhereAction(siteId: string, number: number) {
  return mutate(async () => {
    const user = await requireUser();
    const ticket = await findTicket(db, user, number);
    if (ticket.siteId !== siteId) throw new UserError("This ticket is about another site.");
    const where = await getWhere(user, siteId);
    if (!where.dns) throw new UserError("There is no result yet. Check it first.");
    await addSystemNote(user, ticket.number, whereNote(where, user.name || user.email, (d) => formatDate(new Date(d), user.workspace.timezone)));
  });
}
