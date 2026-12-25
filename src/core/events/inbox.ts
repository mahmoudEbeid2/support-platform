import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { eventDef, getModule, modules } from "@/registry";
import { runHooks } from "@/core/modules/hooks";
import { tellOver } from "@/core/inbox/signal";
import { events } from "./schema";
import { renderEvent, withoutIcon } from "./service";

/** Events whose problem isn't over. Acknowledged ones stay, after those that still need a person. */
export async function listOpenEvents(user: CurrentUser, module: string, siteId?: string) {
  const types = Object.entries(getModule(module)?.events ?? {})
    .filter(([, def]) => def.ackPermission && can(user, def.readPermission))
    .map(([type]) => type);
  if (!types.length) return [];
  const rows = await db
    .select({ event: events, site: { id: sites.id, name: sites.name, domain: sites.domain }, ackedByName: users.name, ackedByEmail: users.email })
    .from(events)
    .leftJoin(users, eq(users.id, events.ackedBy))
    .leftJoin(sites, eq(sites.id, events.siteId))
    .where(
      and(
        eq(events.workspaceId, user.workspace.id),
        eq(events.module, module),
        inArray(events.type, types),
        isNull(events.resolvedAt),
        siteId ? eq(events.siteId, siteId) : undefined,
        // Events without a site are about the system, so limited roles don't see them.
        user.siteScope === "all" ? or(isNull(events.siteId), siteScope(user)) : siteScope(user),
      ),
    )
    .orderBy(sql`${events.ackedAt} is not null`, desc(events.createdAt))
    .limit(100);
  return rows.map(({ event, site, ackedByName, ackedByEmail }) => {
    const { title, lines } = renderEvent(module, { ...event, site }, user.workspace.timezone);
    const allowed = mayAck(user, module, event);
    return {
      id: event.id, severity: event.severity, createdAt: event.createdAt, siteId: event.siteId, title, lines,
      canAck: allowed && !event.ackedAt,
      ackedAt: event.ackedAt,
      // Clients don't need to know who on the team did it.
      ackedBy: allowed ? ackedByName || ackedByEmail : null,
    };
  });
}

/** What happened to a site, the newest first, over all the modules. */
export async function listSiteEvents(user: CurrentUser, site: { id: string; domain: string }, o: { except?: string[]; only?: string[]; limit?: number } = {}) {
  const readable = modules.flatMap((m) => Object.entries(m.events).filter(([type, def]) => def.history !== false && !o.except?.includes(type) && (!o.only || o.only.includes(type)) && can(user, def.readPermission, { siteId: site.id })).map(([type]) => type));
  if (!readable.length) return [];
  const rows = await db
    .select({ event: events, site: { id: sites.id, name: sites.name, domain: sites.domain } })
    .from(events)
    .innerJoin(sites, eq(sites.id, events.siteId))
    .where(and(eq(events.workspaceId, user.workspace.id), eq(events.siteId, site.id), siteScope(user), inArray(events.type, readable)))
    .orderBy(desc(events.createdAt))
    .limit(o.limit ?? 15);
  return rows.map(({ event, site: s }) => {
    const { title, lines } = renderEvent(event.module, { ...event, site: s }, user.workspace.timezone);
    // The icon is for email and Telegram, and the page says already which site it is.
    const text = withoutIcon(title).replace(`${s.domain}: `, "");
    return {
      id: event.id, at: event.createdAt, type: event.type, payload: event.payload,
      tone: event.severity === "critical" ? "bad" as const : event.severity === "warning" ? "warn" as const : /^[🟢✅]/u.test(title) ? "ok" as const : "off" as const,
      title: text.charAt(0).toUpperCase() + text.slice(1),
      lines,
    };
  });
}

export function mayAck(user: CurrentUser, module: string, event: { type: string; siteId: string | null }) {
  const permission = eventDef(module, event.type)?.ackPermission;
  if (!permission) return false;
  return event.siteId ? can(user, permission, { siteId: event.siteId }) : canEverywhere(user, permission);
}

/** "I'm on it." The event stays open until its problem is over (unless it is only news), but modules stop reminding about it. */
export async function ackEvent(user: CurrentUser, eventId: string) {
  const [event] = await db
    .select()
    .from(events)
    .where(and(eq(events.id, eventId), eq(events.workspaceId, user.workspace.id)));
  if (!event || !mayAck(user, event.module, event)) throw new UserError("Event not found.");
  const now = new Date();
  await db.transaction(async (tx) => {
    const done = await tx
      .update(events)
      .set({ ackedAt: now, ackedBy: user.id, ...(eventDef(event.module, event.type)?.closeOnAck && { resolvedAt: now }) })
      .where(and(eq(events.id, eventId), isNull(events.ackedAt), isNull(events.resolvedAt)))
      .returning({ id: events.id });
    if (done.length) {
      await logUserAction(tx, user, {
        action: "event.ack",
        target: { type: "event", id: eventId, name: event.type },
        data: event.siteId ? { siteId: event.siteId } : undefined,
      });
      await runHooks(tx, user.workspace.id, "eventAcked", user, event);
      await tellOver(tx, user.workspace.id, [eventId]);
    }
  });
}
