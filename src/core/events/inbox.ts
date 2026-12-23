import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { eventDef, getModule } from "@/registry";
import { events } from "./schema";
import { renderEvent } from "./service";

/** Events that need a person: not acknowledged, and their problem isn't over. */
export async function listOpenEvents(user: CurrentUser, module: string, siteId?: string) {
  const types = Object.entries(getModule(module)?.events ?? {})
    .filter(([, def]) => def.ackPermission && can(user, def.readPermission))
    .map(([type]) => type);
  if (!types.length) return [];
  const rows = await db
    .select({ event: events, site: { id: sites.id, name: sites.name, domain: sites.domain } })
    .from(events)
    .leftJoin(sites, eq(sites.id, events.siteId))
    .where(
      and(
        eq(events.workspaceId, user.workspace.id),
        eq(events.module, module),
        inArray(events.type, types),
        isNull(events.ackedAt),
        siteId ? eq(events.siteId, siteId) : undefined,
        // Events without a site are about the system, so limited roles don't see them.
        user.siteScope === "all" ? or(isNull(events.siteId), siteScope(user)) : siteScope(user),
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(100);
  return rows.map(({ event, site }) => {
    const { title, lines } = renderEvent(module, { ...event, site }, user.workspace.timezone);
    return { id: event.id, severity: event.severity, createdAt: event.createdAt, siteId: event.siteId, title, lines, canAck: mayAck(user, module, event) };
  });
}

function mayAck(user: CurrentUser, module: string, event: { type: string; siteId: string | null }) {
  const permission = eventDef(module, event.type)?.ackPermission;
  if (!permission) return false;
  return event.siteId ? can(user, permission, { siteId: event.siteId }) : canEverywhere(user, permission);
}

/** "I have seen it." The check itself goes on, and so do its reminders. */
export async function ackEvent(user: CurrentUser, eventId: string) {
  const [event] = await db
    .select()
    .from(events)
    .where(and(eq(events.id, eventId), eq(events.workspaceId, user.workspace.id)));
  if (!event || !mayAck(user, event.module, event)) throw new UserError("Event not found.");
  await db.transaction(async (tx) => {
    const done = await tx
      .update(events)
      .set({ ackedAt: new Date(), ackedBy: user.id })
      .where(and(eq(events.id, eventId), isNull(events.ackedAt)))
      .returning({ id: events.id });
    if (done.length) {
      await logUserAction(tx, user, {
        action: "event.ack",
        target: { type: "event", id: eventId, name: event.type },
        data: event.siteId ? { siteId: event.siteId } : undefined,
      });
    }
  });
}
