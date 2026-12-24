import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import type { EventRecord, RenderedEvent } from "@/core/modules/types";
import type { EmailProvider } from "@/core/notifications/email/config";
import { appUrl } from "@/core/notifications/send";
import { roles } from "@/core/permissions/schema";
import { getCoreSettings } from "@/core/settings/service";
import { users, workspaceMembers } from "@/core/users/schema";
import { eventDef } from "@/registry";
import { events, notifications } from "./schema";

export type Recipient = Pick<typeof notifications.$inferInsert, "channel" | "recipient">;

export interface NewEvent {
  workspaceId: string;
  module: string;
  type: string;
  /** The same key never alerts twice in a workspace. */
  dedupeKey: string;
  siteId?: string;
  payload?: Record<string, unknown>;
  /** Only emails, and only with this provider. */
  onlyProvider?: EmailProvider;
  /** Instead of the people and the group that get the alerts. */
  to?: Recipient[];
  /** Not before this. */
  sendAt?: Date;
}

/**
 * Writes the event and queues its notifications together. Pass the open
 * transaction that changed the state. Returns false for a duplicate.
 */
export async function emitEvent(ex: Executor, { onlyProvider, to, sendAt, ...e }: NewEvent): Promise<boolean> {
  const def = eventDef(e.module, e.type);
  if (!def) throw new Error(`Unknown event type: ${e.module}/${e.type}`);
  const payload = e.payload ?? {};
  const severity = typeof def.severity === "function" ? def.severity(payload) : def.severity;
  return ex.transaction(async (tx) => {
    const [row] = await tx
      .insert(events)
      .values({ ...e, severity, payload })
      .onConflictDoNothing({ target: [events.workspaceId, events.dedupeKey] })
      .returning({ id: events.id });
    if (!row) return false;
    if (def.notify === false) return true;
    const recipients = (to ?? (await alertRecipients(tx, e.workspaceId))).filter((r) => (!onlyProvider && def.notify !== "email") || r.channel === "email");
    if (recipients.length) {
      await tx.insert(notifications).values(recipients.map((r) => ({ ...r, workspaceId: e.workspaceId, eventId: row.id, onlyProvider, nextAttemptAt: sendAt })));
    }
    return true;
  });
}

/** Resolves events whose problem is over: they leave the open list, acknowledged or not. */
export async function closeEvents(
  ex: Executor,
  e: { workspaceId: string; module: string; types: string[]; siteId?: string; payload?: Record<string, unknown> },
) {
  await ex
    .update(events)
    .set({ resolvedAt: new Date() })
    .where(
      and(
        eq(events.workspaceId, e.workspaceId),
        eq(events.module, e.module),
        inArray(events.type, e.types),
        isNull(events.resolvedAt),
        e.siteId ? eq(events.siteId, e.siteId) : undefined,
        e.payload ? sql`${events.payload} @> ${JSON.stringify(e.payload)}::jsonb` : undefined,
      ),
    );
}

export async function alertRecipients(ex: Executor, workspaceId: string): Promise<Recipient[]> {
  const settings = await getCoreSettings(ex, workspaceId);
  let emails = settings.alertEmails;
  if (emails.length === 0) {
    const owners = await ex
      .select({ email: users.email })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.status, "active"), eq(roles.isOwner, true)));
    emails = owners.map((o) => o.email);
  }
  return [
    ...[...new Set(emails.map((e) => e.toLowerCase()))].map((recipient) => ({ channel: "email" as const, recipient })),
    ...(settings.telegramChatId ? [{ channel: "telegram" as const, recipient: settings.telegramChatId }] : []),
  ];
}

export function renderEvent(module: string, event: EventRecord, timezone: string): RenderedEvent {
  const def = eventDef(module, event.type);
  // The type may have been removed from code since the event was written.
  if (!def) return { title: event.type, lines: [JSON.stringify(event.payload)], actions: [] };
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  return def.render(event, { link: appUrl, date: (d) => fmt.format(d).replace(",", "") });
}
