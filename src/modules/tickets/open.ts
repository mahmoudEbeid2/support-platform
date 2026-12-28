import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { can, type CurrentUser } from "@/core/permissions/can";
import { localDay } from "@/core/validation";
import { ticketScope } from "./access";
import { TICKET_TYPES, type TicketType } from "./constants";
import { tickets } from "./schema";

/** In a tooltip. The rest is one click away. */
const NAMED = 5;

export interface OpenOfType {
  type: TicketType;
  count: number;
  urgent: number;
  overdue: number;
  /** The urgent ones first, then the newest. */
  named: { number: number; title: string }[];
}
export interface OpenTickets { total: number; urgent: number; overdue: number; types: OpenOfType[] }
export type OpenBySite = Record<string, OpenTickets>;

/** Tickets that aren't done, by site and type, in one query. Null for people who don't see tickets. */
export async function openBySite(user: CurrentUser, siteId?: string): Promise<OpenBySite | null> {
  if (!can(user, "tickets.read", siteId ? { siteId } : undefined)) return null;
  // Due days are saved as midnight in UTC, and a ticket is late from the day after.
  const today = `${localDay(new Date(), user.workspace.timezone)}T00:00:00Z`;
  const rows = await db
    .select({
      siteId: sql<string>`${tickets.siteId}`, type: tickets.type, count: sql<number>`count(*)::int`,
      urgent: sql<number>`(count(*) filter (where ${tickets.priority} = 'urgent'))::int`,
      overdue: sql<number>`(count(*) filter (where ${tickets.dueAt} < ${today}::timestamptz))::int`,
      named: sql<OpenOfType["named"]>`to_json((array_agg(json_build_object('number', ${tickets.number}, 'title', ${tickets.title}) order by (${tickets.priority} = 'urgent') desc, ${tickets.number} desc))[1:${sql.raw(String(NAMED))}])`,
    })
    .from(tickets)
    .where(and(ticketScope(user), ne(tickets.status, "done"), siteId ? eq(tickets.siteId, siteId) : isNotNull(tickets.siteId)))
    .groupBy(tickets.siteId, tickets.type);
  const bySite: OpenBySite = {};
  for (const { siteId: id, ...t } of rows) {
    const site = (bySite[id] ??= { total: 0, urgent: 0, overdue: 0, types: [] });
    site.total += t.count;
    site.urgent += t.urgent;
    site.overdue += t.overdue;
    site.types.push(t);
  }
  for (const s of Object.values(bySite)) s.types.sort((a, b) => TICKET_TYPES.indexOf(a.type) - TICKET_TYPES.indexOf(b.type));
  return bySite;
}

export const NO_OPEN: OpenTickets = { total: 0, urgent: 0, overdue: 0, types: [] };

/** All sites together, for the dashboard. */
export const openByType = (bySite: OpenBySite) =>
  TICKET_TYPES.map((type) => {
    const of = Object.values(bySite).flatMap((s) => s.types.filter((t) => t.type === type));
    const sum = (key: "count" | "urgent" | "overdue") => of.reduce((n, t) => n + t[key], 0);
    return { type, count: sum("count"), urgent: sum("urgent"), overdue: sum("overdue") };
  }).filter((t) => t.count > 0);
