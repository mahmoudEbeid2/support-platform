import { and, desc, eq, gt, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { deliveryLog, events, notifications } from "@/core/events/schema";
import { emitEvent, renderEvent } from "@/core/events/service";
import type { RenderedEvent } from "@/core/modules/types";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { getCoreSettings } from "@/core/settings/service";
import { sites } from "@/core/sites/schema";
import { workspaces } from "@/core/workspaces/schema";
import { type EmailProvider, type EmailSetup, emailSetup, missingSettings, providerName } from "./email/config";
import { type Delivery, DeliveryError, type DeliverOptions } from "./email/deliver";
import { type Email, sendEmail, sendTelegram } from "./send";

const MAX_ATTEMPTS = 8;
/** If the worker dies mid-send, the row becomes due again after this. */
const CLAIM_MINUTES = 5;

export interface Senders {
  email(to: string, m: RenderedEvent, notificationId: string, options: DeliverOptions): Promise<Delivery | void>;
  telegram(chatId: string, m: RenderedEvent): Promise<void>;
}

export const realSenders: Senders = {
  email: (to, m, id, options) => sendEmail({ to, subject: m.title, lines: m.lines, actions: m.actions, idempotencyKey: id }, options),
  telegram: sendTelegram,
};

type Row = typeof notifications.$inferSelect;
const change = (id: string, values: Partial<Row>) => db.update(notifications).set(values).where(eq(notifications.id, id));

const FROM_STATUS = { sent: "sent", pending: "retry", failed: "failed" } as const;

/** Writes down how one attempt went. A log that can't be written must not send the message again. */
async function logDelivery(n: Row, about: string, result: Partial<Row>) {
  await db
    .insert(deliveryLog)
    .values({
      workspaceId: n.workspaceId, channel: n.channel, recipient: n.recipient, eventId: n.eventId, about, attempts: n.attempts,
      provider: n.channel === "telegram" ? "telegram" : result.provider, status: FROM_STATUS[result.status!],
      error: result.error ?? (result.failures?.length ? result.failures.map((f) => `${providerName[f.provider]}: ${f.error}`).join(" · ") : null),
    })
    .catch((err: Error) => console.error("[notifications] log:", err.message));
}

/**
 * Sends one notification and says what to write down. An email is never sent
 * twice: `trying` is saved before a provider gets it. When it is still there on
 * the next attempt, the worker died in between. Resend knows the email by its key,
 * so asking it again is safe. SMTP can't tell, so then we stop.
 */
async function attempt(n: Row, message: RenderedEvent, senders: Senders, setup: EmailSetup): Promise<Partial<Row>> {
  const done = { status: "sent" as const, sentAt: new Date(), error: null };
  if (n.trying === "smtp") {
    return { status: "failed", trying: null, error: "SMTP: the worker stopped while it was sending, so the email may have arrived. It was not sent again." };
  }
  try {
    if (n.channel === "telegram") {
      await senders.telegram(n.recipient, message);
      return { ...done, sentAt: new Date() };
    }
    const sent = await senders.email(n.recipient, message, n.id, {
      setup,
      only: n.onlyProvider ?? n.trying ?? undefined,
      beforeTry: async (provider) => void (await change(n.id, { trying: provider })),
    });
    return { ...done, sentAt: new Date(), trying: null, provider: sent?.provider, failures: sent?.failures.length ? sent.failures : null };
  } catch (err) {
    const again = !n.onlyProvider && (!(err instanceof DeliveryError) || err.again) && n.attempts < MAX_ATTEMPTS;
    const backoffSeconds = Math.min(30 * 2 ** (n.attempts - 1), 3600);
    return {
      status: again ? "pending" : "failed",
      error: (err as Error).message.slice(0, 500),
      failures: err instanceof DeliveryError ? err.failures : null,
      // It still isn't known whether Resend got it the first time.
      trying: n.trying,
      nextAttemptAt: new Date(Date.now() + backoffSeconds * 1000),
    };
  }
}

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
      const { emailProvider } = await getCoreSettings(db, n.workspaceId);
      const result = await attempt(n, renderEvent(e.module, { ...e, site }, timezone), senders, emailSetup(process.env, emailProvider));
      await change(n.id, result);
      await logDelivery(n, e.type, result);
    }),
  );
  return rows.length;
}

export async function sendTestAlert(user: CurrentUser, onlyProvider?: EmailProvider) {
  authorize(user, "core.settings.manage");
  const { primary, fallback } = emailSetup();
  if (onlyProvider && ![primary, fallback].includes(onlyProvider)) throw new UserError(`${providerName[onlyProvider]} isn't fully set in .env.`);
  await emitEvent(db, {
    workspaceId: user.workspace.id,
    module: "core",
    type: "alert.test",
    dedupeKey: `alert.test:${crypto.randomUUID()}`,
    payload: { by: user.email },
    onlyProvider,
  });
}

/** How emails go out now, and whether the primary provider had to be replaced lately. */
export async function emailStatus(user: CurrentUser) {
  authorize(user, "core.settings.manage");
  const { emailProvider } = await getCoreSettings(db, user.workspace.id);
  const sent = and(eq(notifications.workspaceId, user.workspace.id), eq(notifications.channel, "email"), eq(notifications.status, "sent"));
  const latest = async (where?: SQL) => {
    const [row] = await db
      .select({ at: notifications.sentAt, provider: notifications.provider, failures: notifications.failures })
      .from(notifications).where(and(sent, where)).orderBy(desc(notifications.sentAt)).limit(1);
    return row ?? null;
  };
  const [lastSent, replaced] = await Promise.all([latest(), latest(isNotNull(notifications.failures))]);
  const failure = replaced?.failures?.[0];
  // Over as soon as that provider sends something again.
  const recovered = failure && (await latest(and(eq(notifications.provider, failure.provider), gt(notifications.sentAt, replaced!.at!))));
  return { ...emailSetup(process.env, emailProvider), chosen: emailProvider, missing: missingSettings(), lastSent, warning: failure && !recovered ? { ...failure, sentWith: replaced!.provider! } : null };
}

export async function recentNotifications(user: CurrentUser) {
  authorize(user, "core.settings.manage");
  return db
    .select({
      id: notifications.id, channel: notifications.channel, recipient: notifications.recipient,
      status: notifications.status, error: notifications.error, provider: notifications.provider, failures: notifications.failures, createdAt: notifications.createdAt, type: events.type,
    })
    .from(notifications)
    .innerJoin(events, eq(events.id, notifications.eventId))
    .where(eq(notifications.workspaceId, user.workspace.id))
    .orderBy(sql`${notifications.createdAt} desc`)
    .limit(10);
}

/** Sends an email that isn't about an event, such as an invitation, and writes it down. `about` says which kind. */
export async function sendDirectEmail(workspaceId: string | null, about: string, m: Email) {
  const chosen = workspaceId ? (await getCoreSettings(db, workspaceId)).emailProvider : "";
  const log = (values: Pick<typeof deliveryLog.$inferInsert, "status" | "provider" | "error">) =>
    db.insert(deliveryLog).values({ workspaceId, channel: "email", recipient: m.to, about, ...values }).catch((err: Error) => console.error("[email] log:", err.message));
  try {
    const { provider } = await sendEmail(m, { setup: emailSetup(process.env, chosen) });
    await log({ status: "sent", provider });
  } catch (err) {
    await log({ status: "failed", error: (err as Error).message.slice(0, 500) });
    throw err;
  }
}
