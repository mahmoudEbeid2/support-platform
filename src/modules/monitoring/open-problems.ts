import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/core/db/client";
import { mayAck } from "@/core/events/inbox";
import { events } from "@/core/events/schema";
import { showPages, type PageFinding, type ShownPage } from "@/core/pages/findings";
import { can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { lifecycleOf } from "@/core/sites/constants";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { eventDef, kindDefs, modules } from "@/registry";
import { formatDate } from "@/ui/format";
import { changePath, problemPath } from "./paths";
import { problemGroup, problemKey, problemText, sentence, type ProblemGroup } from "./problem-text";
import { DAY } from "./queries";
import { eventSeverity, toneOf } from "./severity";

export const PROBLEM_DAYS = 7;

export interface OpenProblem {
  id: string;
  group: ProblemGroup;
  /** In the severity map: "noindex", "expiry_urgent". */
  kind: string;
  /** From the severity map: "bad" is critical, "warn" a warning. */
  tone: "bad" | "warn";
  title: string;
  /** Without the duration: "Hidden from Google". */
  short: string;
  text: string;
  /** Of an expiry date: "domain", "ssl" or "renewal". */
  about: string | null;
  since: Date;
  /** `since`, written in the workspace's time zone. */
  sinceText: string;
  /** What a check found: "Server error (HTTP 503)". */
  cause: string;
  site: { id: string; name: string; domain: string } | null;
  /** Where the change can be accepted as intentional, inside the site's page. */
  change: string | null;
  /** What was found on which pages. */
  pages: { shown: ShownPage[]; total: number; href: string } | null;
  canAck: boolean;
  acked: boolean;
  /** Only for people who may acknowledge. */
  ackedBy: string | null;
}

type EventRow = typeof events.$inferSelect;
const infoOf = (event: EventRow, now: Date, timezone: string) => (event.module === "monitoring" ? null : (eventDef(event.module, event.type)?.problem?.(event, { now, date: (d) => formatDate(d, timezone, false) }) ?? null));
const keyOf = (event: EventRow, now: Date) => infoOf(event, now, "UTC")?.key ?? problemKey(event);

function categoryOf(event: EventRow) {
  const kind = eventDef(event.module, event.type)?.kind;
  return kindDefs.get(typeof kind === "function" ? kind(event.payload) : (kind ?? ""))?.category;
}

export type ProblemRow = Awaited<ReturnType<typeof listProblems>>[number];

/** Problems that were open at any time in the last week, the newest first. */
export async function listProblems(user: CurrentUser, now: Date, o: { siteId?: string; openOnly?: boolean } = {}) {
  // Of every module: a site without a design update for months is on the list too.
  const types = modules.flatMap((m) => Object.entries(m.events)).filter(([, def]) => def.problem && can(user, def.readPermission)).map(([type]) => type);
  const rows = await db
    .select({ event: events, site: { id: sites.id, name: sites.name, domain: sites.domain }, status: sites.status, stage: sites.stage, name: users.name, email: users.email })
    .from(events)
    .leftJoin(sites, eq(sites.id, events.siteId))
    .leftJoin(users, eq(users.id, events.ackedBy))
    .where(
      and(
        eq(events.workspaceId, user.workspace.id),
        inArray(events.type, types),
        o.siteId ? eq(events.siteId, o.siteId) : undefined,
        isNull(sites.archivedAt),
        o.openOnly ? isNull(events.resolvedAt) : or(isNull(events.resolvedAt), gt(events.resolvedAt, new Date(now.getTime() - PROBLEM_DAYS * DAY))),
        // Events without a site are about the system, so limited roles don't see them.
        user.siteScope === "all" ? or(isNull(events.siteId), siteScope(user)) : siteScope(user),
      ),
    )
    .orderBy(desc(events.createdAt));
  return rows
    .map(({ event, site, status, stage, name, email }) => ({ event, site, live: !status || lifecycleOf({ status, stage: stage! }) === "live", key: keyOf(event, now), group: problemGroup(event.type), ackedBy: name || email }))
    // Of a site that isn't live, the lists only have what alerts too: its dates, domain and certificate. Its own page has everything.
    .filter((p) => p.live || !!o.siteId || categoryOf(p.event) === "renewals");
}

/** Of these, the ones that are open now: one per problem, the worst first. Those somebody works on go last. */
export function openProblems(user: CurrentUser, rows: ProblemRow[], now: Date, registrarOf: (domain: string) => string | null | undefined): OpenProblem[] {
  const open = [...rows].reverse().filter((p) => !p.event.resolvedAt);
  const newest = [...new Map(open.map((r) => [r.key, r])).values()].sort((a, b) => a.event.createdAt.getTime() - b.event.createdAt.getTime());
  return newest
    .map(({ event, group, site, ackedBy }): OpenProblem => {
      const allowed = mayAck(user, event.module, event);
      const other = infoOf(event, now, user.workspace.timezone);
      const since = event.payload.since ? new Date(String(event.payload.since)) : event.createdAt;
      const shown = showPages((event.payload.pages ?? []) as PageFinding[]);
      return {
        id: event.id, group, site, since, sinceText: formatDate(since, user.workspace.timezone),
        about: group === "expiry" ? String(event.payload.kind) : null,
        kind: String(event.payload.check ?? event.type.replace("monitoring.", "")),
        tone: toneOf(eventSeverity(event, now)),
        cause: sentence(event.payload.cause).replace(/\.$/, ""),
        ...(other ? { title: other.title, short: other.short, text: other.text } : problemText(event, { now, date: (d) => formatDate(d, user.workspace.timezone, false), registrar: registrarOf(String(event.payload.name)) })),
        change: allowed && site && event.payload.accept ? changePath(site.id, String(event.payload.accept)) : null,
        pages: site && event.payload.incident && shown.length ? { shown, total: Number(event.payload.pagesTotal), href: problemPath(site.id, String(event.payload.incident)) } : null,
        canAck: allowed && !event.ackedAt,
        acked: !!event.ackedAt,
        ackedBy: allowed && event.ackedAt ? ackedBy : null,
      };
    })
    .sort((a, b) => Number(a.acked) - Number(b.acked) || Number(b.group === "down") - Number(a.group === "down") || Number(b.tone === "bad") - Number(a.tone === "bad"));
}
