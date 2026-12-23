import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { emitEvent, renderEvent } from "@/core/events/service";
import type { RenderedEvent } from "@/core/modules/types";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { sites } from "@/core/sites/schema";
import { workspaces } from "@/core/workspaces/schema";
import { sendEmail, sendTelegram } from "./send";

const MAX_ATTEMPTS = 8;
/** If the worker dies mid-send, the row becomes due again after this. */
const CLAIM_MINUTES = 5;

export interface Senders {
  email(to: string, m: RenderedEvent, notificationId: string): Promise<void>;
  telegram(chatId: string, m: RenderedEvent): Promise<void>;
}

const realSenders: Senders = {
  email: (to, m, id) => sendEmail({ to, subject: m.title, lines: m.lines, actions: m.actions, idempotencyKey: id }),
  telegram: sendTelegram,
};

/** Sends what is due. Returns how many were attempted. */
export async function dispatchNotifications(senders: Senders = realSenders) {
  const due = db
    .select({ id: notifications.id })
    .from(notifications)
    .where(sql`${notifications.status} = 'pending' and ${notifications.nextAttemptAt} <= now()`)
    .orderBy(notifications.createdAt)
    .limit(20)
    .for("update", { skipLocked: true });
  const claimed = await db
    .update(notifications)
    .set({
      attempts: sql`${notifications.attempts} + 1`,
      nextAttemptAt: sql`now() + make_interval(mins => ${CLAIM_MINUTES})`,
    })
    .where(inArray(notifications.id, due))
    .returning({ id: notifications.id });
  if (!claimed.length) return 0;

  const rows = await db
    .select({ n: notifications, e: events, timezone: workspaces.timezone, site: { id: sites.id, name: sites.name, domain: sites.domain } })
    .from(notifications)
    .innerJoin(events, eq(events.id, notifications.eventId))
    .innerJoin(workspaces, eq(workspaces.id, notifications.workspaceId))
    .leftJoin(sites, eq(sites.id, events.siteId))
    .where(inArray(notifications.id, claimed.map((c) => c.id)));

  await Promise.all(
    rows.map(async ({ n, e, timezone, site }) => {
      try {
        const message = renderEvent(e.module, { ...e, site }, timezone);
        if (n.channel === "email") await senders.email(n.recipient, message, n.id);
        else await senders.telegram(n.recipient, message);
        await db.update(notifications).set({ status: "sent", sentAt: new Date(), error: null }).where(eq(notifications.id, n.id));
      } catch (err) {
        const backoffSeconds = Math.min(30 * 2 ** (n.attempts - 1), 3600);
        await db
          .update(notifications)
          .set({
            status: n.attempts >= MAX_ATTEMPTS ? "failed" : "pending",
            error: (err as Error).message.slice(0, 500),
            nextAttemptAt: new Date(Date.now() + backoffSeconds * 1000),
          })
          .where(eq(notifications.id, n.id));
      }
    }),
  );
  return rows.length;
}

export async function sendTestAlert(user: CurrentUser) {
  authorize(user, "core.settings.manage");
  await emitEvent(db, {
    workspaceId: user.workspace.id,
    module: "core",
    type: "alert.test",
    dedupeKey: `alert.test:${crypto.randomUUID()}`,
    payload: { by: user.email },
  });
}

export async function recentNotifications(user: CurrentUser) {
  authorize(user, "core.settings.manage");
  return db
    .select({
      id: notifications.id, channel: notifications.channel, recipient: notifications.recipient,
      status: notifications.status, error: notifications.error, createdAt: notifications.createdAt, type: events.type,
    })
    .from(notifications)
    .innerJoin(events, eq(events.id, notifications.eventId))
    .where(eq(notifications.workspaceId, user.workspace.id))
    .orderBy(sql`${notifications.createdAt} desc`)
    .limit(10);
}
