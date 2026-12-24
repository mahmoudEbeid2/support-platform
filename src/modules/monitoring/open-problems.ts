import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/core/db/client";
import { mayAck } from "@/core/events/inbox";
import { events } from "@/core/events/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { getModule } from "@/registry";
import { formatDate } from "@/ui/format";
import { problemGroup, problemKey, problemText, type ProblemGroup } from "./problem-text";
import { DAY } from "./queries";

export const PROBLEM_DAYS = 7;

export interface OpenProblem {
  id: string;
  group: ProblemGroup;
  /** The severity: "bad" is critical, "warn" a warning. */
  tone: "bad" | "warn";
  title: string;
  /** Without the duration: "Hidden from Google". */
  short: string;
  text: string;
  site: { id: string; name: string; domain: string } | null;
  /** Where the change can be accepted as intentional, inside the site's page. */
  change: string | null;
  canAck: boolean;
  acked: boolean;
  /** Only for people who may acknowledge. */
  ackedBy: string | null;
}

export type ProblemRow = Awaited<ReturnType<typeof listProblems>>[number];

/** Problems that were open at any time in the last week, the newest first. */
export async function listProblems(user: CurrentUser, now: Date, siteId?: string) {
  // A reminder repeats a problem that is on the list already.
  const types = Object.entries(getModule("monitoring")!.events).filter(([type, def]) => def.ackPermission && type !== "monitoring.reminder").map(([type]) => type);
  const rows = await db
    .select({ event: events, site: { id: sites.id, name: sites.name, domain: sites.domain }, paused: sites.status, name: users.name, email: users.email })
    .from(events)
    .leftJoin(sites, eq(sites.id, events.siteId))
    .leftJoin(users, eq(users.id, events.ackedBy))
    .where(
      and(
        eq(events.workspaceId, user.workspace.id),
        eq(events.module, "monitoring"),
        inArray(events.type, types),
        siteId ? eq(events.siteId, siteId) : undefined,
        isNull(sites.archivedAt),
        or(isNull(events.resolvedAt), gt(events.resolvedAt, new Date(now.getTime() - PROBLEM_DAYS * DAY))),
        // Events without a site are about the system, so limited roles don't see them.
        user.siteScope === "all" ? or(isNull(events.siteId), siteScope(user)) : siteScope(user),
      ),
    )
    .orderBy(desc(events.createdAt));
  return rows
    .map(({ event, site, paused, name, email }) => ({ event, site, paused: paused === "paused", key: problemKey(event), group: problemGroup(event.type), ackedBy: name || email }))
    // A paused site only keeps its expiry dates: it still has to be paid for.
    .filter((p) => !p.paused || p.group === "expiry");
}

/** Of these, the ones that are open now: one per problem, the worst first. Those somebody works on go last. */
export function openProblems(user: CurrentUser, rows: ProblemRow[], now: Date, registrarOf: (domain: string) => string | null | undefined): OpenProblem[] {
  const open = [...rows].reverse().filter((p) => !p.event.resolvedAt);
  const newest = [...new Map(open.map((r) => [r.key, r])).values()].sort((a, b) => a.event.createdAt.getTime() - b.event.createdAt.getTime());
  return newest
    .map(({ event, group, site, ackedBy }): OpenProblem => {
      const allowed = mayAck(user, "monitoring", event);
      return {
        id: event.id, group, site,
        tone: event.severity === "critical" ? "bad" : "warn",
        ...problemText(event, { now, date: (d) => formatDate(d, user.workspace.timezone, false), registrar: registrarOf(String(event.payload.name)) }),
        change: allowed && site && event.payload.accept ? changePath(site.id, String(event.payload.accept)) : null,
        canAck: allowed && !event.ackedAt,
        acked: !!event.ackedAt,
        ackedBy: allowed && event.ackedAt ? ackedBy : null,
      };
    })
    .sort((a, b) => Number(a.acked) - Number(b.acked) || Number(b.group === "down") - Number(a.group === "down") || Number(b.tone === "bad") - Number(a.tone === "bad"));
}

/** The card with "Intentional change" for a baseline. */
export const changePath = (siteId: string, kind: string) => `/sites/${siteId}/${kind === "dns" ? "renewals" : "content"}#${kind}`;
