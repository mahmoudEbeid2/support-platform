import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { deliveryLog, events, notifications } from "@/core/events/schema";
import { alertRecipients, deliver, emitEvent, renderEvent } from "@/core/events/service";
import type { RenderedEvent } from "@/core/modules/types";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { checkTestLimit, mailConfig, telegramSettings, telegramToken, triedWith } from "@/core/settings/sending";
import { sites } from "@/core/sites/schema";
import { email } from "@/core/validation";
import { workspaces } from "@/core/workspaces/schema";
import { isLive } from "@/core/sites/live";
import { eventDef, kindDefs } from "@/registry";
import { LIVE_ONLY } from "./categories";
import { type EmailProvider, emailSetup, type MailConfig, providerName } from "./email/config";
import { testEmail } from "./email/direct";
import { eventEmail } from "./email/event-email";
import { explain } from "./email/explain";
import { type Delivery, DeliveryError, type DeliverOptions } from "./email/deliver";
import { pushMessage, type PushPayload } from "@/core/push/message";
import { deviceLabels, sendToDevice } from "@/core/push/devices";
import { PushError } from "@/core/push/send";
import { deliverTo } from "./rules/route";
import { eventEscalations, notificationRules } from "./schema";
import { appUrl, type Email, sendEmail, sendTelegram } from "./send";

const MAX_ATTEMPTS = 8;
/** If the worker dies mid-send, the row becomes due again after this. */
const CLAIM_MINUTES = 5;

export interface Senders {
  /** `mail` is the same message, laid out for an email. */
  email(to: string, m: RenderedEvent, notificationId: string, options: DeliverOptions, mail: Email): Promise<Delivery | void>;
  telegram(chatId: string, m: RenderedEvent, token: string): Promise<void>;
  /** `make` writes the message for the owner of the device, or null when they may not see it any more. */
  push(deviceId: string, make: (user: CurrentUser) => PushPayload | null): Promise<void>;
}

export const realSenders: Senders = {
  email: (_to, _m, id, options, mail) => sendEmail({ ...mail, idempotencyKey: id }, options),
  telegram: (chatId, m, token) => sendTelegram(token, chatId, m),
  push: (deviceId, make) => sendToDevice(deviceId, make),
};

type Row = typeof notifications.$inferSelect;
const change = (id: string, values: Partial<Row>) => db.update(notifications).set(values).where(eq(notifications.id, id));

const FROM_STATUS = { sent: "sent", pending: "retry", failed: "failed" } as const;

/** Writes down how one attempt went. A log that can't be written must not send the message again. */
async function logDelivery(n: Row, recipient: string, about: string, result: Partial<Row>) {
  await db
    .insert(deliveryLog)
    .values({
      workspaceId: n.workspaceId, channel: n.channel, recipient, eventId: n.eventId, about, attempts: n.attempts,
      provider: n.channel === "telegram" ? "telegram" : result.provider, status: FROM_STATUS[result.status!],
      failures: result.failures?.length ? result.failures : null,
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
async function attempt(n: Row, message: RenderedEvent, mail: Email, push: Parameters<Senders["push"]>[1], senders: Senders, config: MailConfig): Promise<Partial<Row> & { gone?: true }> {
  const done = { status: "sent" as const, sentAt: new Date(), error: null };
  if (n.trying === "smtp") {
    return { status: "failed", trying: null, error: "SMTP: the worker stopped while it was sending, so the email may have arrived. It was not sent again." };
  }
  try {
    if (n.channel === "telegram") {
      await senders.telegram(n.recipient, message, await telegramToken(n.workspaceId));
      return { ...done, sentAt: new Date() };
    }
    if (n.channel === "push") {
      await senders.push(n.recipient, push);
      return { ...done, sentAt: new Date() };
    }
    const sent = await senders.email(n.recipient, message, n.id, {
      config,
      only: n.onlyProvider ?? n.trying ?? undefined,
      beforeTry: async (provider) => void (await change(n.id, { trying: provider })),
    }, mail);
    return { ...done, sentAt: new Date(), trying: null, provider: sent?.provider, failures: sent?.failures.length ? sent.failures : null };
  } catch (err) {
    const again = !n.onlyProvider && (err instanceof DeliveryError ? err.again : err instanceof PushError ? err.kind === "again" : true) && n.attempts < MAX_ATTEMPTS;
    // The device was removed, and it is off the list already.
    if (err instanceof PushError && err.kind === "gone") return { status: "failed", error: err.message, gone: true };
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

/** What the quiet hours kept back: one message for each address, or as it was when there is only one. */
async function releaseHeld() {
  await db.transaction(async (tx) => {
    // One at a time: two workers that each see a part of it would send two summaries.
    const lock = await tx.execute<{ ok: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext('release-held')) as ok`);
    if (!lock.rows[0]?.ok) return;
    const rows = await tx
      .select({ n: notifications, e: events, timezone: workspaces.timezone, site: { id: sites.id, name: sites.name, domain: sites.domain } })
      .from(notifications)
      .innerJoin(events, eq(events.id, notifications.eventId))
      .innerJoin(workspaces, eq(workspaces.id, notifications.workspaceId))
      .leftJoin(sites, eq(sites.id, events.siteId))
      .where(and(eq(notifications.status, "pending"), lte(notifications.heldUntil, sql`now()`), lte(notifications.nextAttemptAt, sql`now()`)))
      .orderBy(events.createdAt)
      .limit(1000)
      .for("update", { of: notifications, skipLocked: true });
    const groups: Record<string, typeof rows> = {};
    for (const r of rows) (groups[`${r.n.workspaceId} ${r.n.channel} ${r.n.recipient}`] ??= []).push(r);
    for (const group of Object.values(groups)) {
      const ids = group.map((r) => r.n.id);
      if (group.length === 1) {
        await tx.update(notifications).set({ heldUntil: null }).where(inArray(notifications.id, ids));
        continue;
      }
      const { workspaceId, channel, recipient } = group[0]!.n;
      const items = group.map(({ e, site, timezone }) => ({ title: renderEvent(e.module, { ...e, site }, timezone).title, at: e.createdAt.toISOString() }));
      await emitEvent(tx, { workspaceId, module: "core", type: "news.summary", dedupeKey: `news.summary:${crypto.randomUUID()}`, payload: { items }, to: [{ channel, recipient }] });
      await tx.update(notifications).set({ status: "sent", bundled: true, sentAt: new Date() }).where(inArray(notifications.id, ids));
    }
  });
}

/** Tells more people about problems nobody took in time. */
export async function escalateDue() {
  const due = await db.select({ id: eventEscalations.id }).from(eventEscalations).where(and(isNull(eventEscalations.doneAt), lte(eventEscalations.dueAt, sql`now()`))).limit(100);
  for (const { id } of due) {
    await db.transaction(async (tx) => {
      const [x] = await tx.update(eventEscalations).set({ doneAt: new Date() }).where(and(eq(eventEscalations.id, id), isNull(eventEscalations.doneAt))).returning();
      if (!x) return;
      const [rule] = await tx.select().from(notificationRules).where(eq(notificationRules.id, x.ruleId));
      // Locked, so "I'm on it" can't come in between.
      const [event] = await tx.select().from(events).where(eq(events.id, x.eventId)).for("update");
      if (!rule?.enabled || !event || event.ackedAt || event.resolvedAt) return;
      const def = eventDef(event.module, event.type);
      if (!def?.kind) return;
      const kind = typeof def.kind === "function" ? def.kind(event.payload) : def.kind;
      if (event.siteId && LIVE_ONLY.includes(kindDefs.get(kind)!.category) && !(await isLive(tx, event.siteId))) return;
      const to = await deliverTo(tx, { workspaceId: event.workspaceId, siteId: event.siteId, kind, severity: event.severity, permission: def.readPermission }, [{ targets: rule.escalateTargets, channels: rule.channels }]);
      await deliver(tx, event, kind, to, { escalated: true });
    });
  }
  return due.length;
}

/** Says that messages don't arrive: once a day for each channel, and never about itself. */
async function reportFailure(n: Row, recipient: string, type: string, error: string | null) {
  if (type === "alert.test" || type === "delivery.failing") return;
  await emitEvent(db, {
    workspaceId: n.workspaceId, module: "core", type: "delivery.failing", dedupeKey: `delivery.failing:${n.channel}:${new Date().toISOString().slice(0, 10)}`,
    payload: { channel: n.channel, recipient, error },
  }).catch((err: Error) => console.error("[notifications] report:", err.message));
}

/** Sends what is due. Returns how many were attempted. */
export async function dispatchNotifications(senders: Senders = realSenders) {
  await releaseHeld();
  const due = db
    .select({ id: notifications.id })
    .from(notifications)
    .where(sql`${notifications.status} = 'pending' and ${notifications.nextAttemptAt} <= now() and ${notifications.heldUntil} is null`)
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
    .select({ n: notifications, e: events, timezone: workspaces.timezone, workspace: workspaces.name, site: { id: sites.id, name: sites.name, domain: sites.domain } })
    .from(notifications)
    .innerJoin(events, eq(events.id, notifications.eventId))
    .innerJoin(workspaces, eq(workspaces.id, notifications.workspaceId))
    .leftJoin(sites, eq(sites.id, events.siteId))
    .where(inArray(notifications.id, claimed.map((c) => c.id)));

  // Looked up before: a device that is gone has no name any more.
  const device = await deviceLabels(rows.flatMap(({ n }) => (n.channel === "push" ? n.recipient : [])));
  await Promise.all(
    rows.map(async ({ n, e, timezone, workspace, site }) => {
      const recipient = n.channel === "push" ? device(n.recipient) : n.recipient;
      const message = renderEvent(e.module, { ...e, site }, timezone);
      const mail = eventEmail(e.module, { ...e, site }, message, { to: n.recipient, workspace, timezone, link: appUrl, reason: n.reason, escalated: n.escalated });
      if (n.escalated) message.title = `Nobody is on it yet: ${message.title}`;
      const { gone, ...result } = await attempt(n, message, mail, (user) => pushMessage(user, n, e, site, timezone), senders, await mailConfig(n.workspaceId));
      await change(n.id, result);
      await logDelivery(n, recipient, e.type, result);
      // Somebody removed the app or cleared the browser. Nothing is broken.
      if (result.status === "failed" && !gone) await reportFailure(n, recipient, e.type, result.error ?? null);
    }),
  );
  return rows.length;
}

export async function sendTestAlert(user: CurrentUser, onlyProvider?: EmailProvider) {
  authorize(user, "core.settings.manage");
  const { primary, fallback } = emailSetup(await mailConfig(user.workspace.id));
  if (onlyProvider && ![primary, fallback].includes(onlyProvider)) throw new UserError(`${providerName[onlyProvider]} isn't fully set.`);
  await emitEvent(db, {
    workspaceId: user.workspace.id,
    module: "core",
    type: "alert.test",
    dedupeKey: `alert.test:${crypto.randomUUID()}`,
    payload: { by: user.email },
    onlyProvider,
    to: await alertRecipients(db, user.workspace.id),
  });
}

export async function recentNotifications(user: CurrentUser) {
  authorize(user, "core.settings.manage");
  const rows = await db
    .select({
      id: notifications.id, channel: notifications.channel, recipient: notifications.recipient,
      status: notifications.status, error: notifications.error, provider: notifications.provider, failures: notifications.failures, bundled: notifications.bundled, heldUntil: notifications.heldUntil, createdAt: notifications.createdAt, type: events.type,
    })
    .from(notifications)
    .innerJoin(events, eq(events.id, notifications.eventId))
    .where(eq(notifications.workspaceId, user.workspace.id))
    .orderBy(sql`${notifications.createdAt} desc`)
    .limit(10);
  const device = await deviceLabels(rows.flatMap((r) => (r.channel === "push" ? r.recipient : [])));
  return rows.map((r) => (r.channel === "push" ? { ...r, recipient: device(r.recipient) } : r));
}

/** Sends an email that isn't about an event, such as an invitation, and writes it down. `about` says which kind. */
export async function sendDirectEmail(workspaceId: string | null, about: string, m: Email, options: Omit<DeliverOptions, "config"> = {}) {
  const log = (values: Pick<typeof deliveryLog.$inferInsert, "status" | "provider" | "error" | "failures">) =>
    db.insert(deliveryLog).values({ workspaceId, channel: "email", recipient: m.to, about, ...values }).catch((err: Error) => console.error("[email] log:", err.message));
  try {
    const { provider, failures } = await sendEmail(m, { ...options, config: await mailConfig(workspaceId) });
    await log({ status: "sent", provider, failures: failures.length ? failures : null });
  } catch (err) {
    await log({ status: "failed", error: (err as Error).message.slice(0, 500), failures: err instanceof DeliveryError ? err.failures : null });
    throw err;
  }
}

/* ---------- Tests from the settings pages ---------- */

/** The words for the person, and what the server really said. */
const inPlain = (plain: string | null, said: string) => new UserError(plain ? `${plain} It said: “${said}”` : `It said: “${said}”`);

/** One email with one provider, right now, with the saved settings. Says exactly what went wrong. */
export async function sendTestEmail(user: CurrentUser, provider: EmailProvider, to: string, transports?: DeliverOptions["transports"]) {
  authorize(user, "settings.email");
  const address = email.parse(to);
  const config = await mailConfig(user.workspace.id);
  const { primary, fallback } = emailSetup(config);
  if (![primary, fallback].includes(provider)) throw new UserError(`${providerName[provider]} isn't fully set yet.`);
  await checkTestLimit(user);
  try {
    await sendDirectEmail(user.workspace.id, "test", testEmail({ to: address, by: user.name || user.email, workspace: user.workspace.name, provider: providerName[provider] }), { only: provider, transports });
  } catch (err) {
    if (!(err instanceof DeliveryError)) throw err;
    const said = err.failures[0]!.error;
    throw inPlain(explain(provider, said, triedWith(provider, config)), said);
  }
  return `${providerName[provider]} accepted the email to ${address}. Check that it arrived, also under spam.`;
}

/** One message to the default group, right now. */
export async function sendTestTelegram(user: CurrentUser, send: Senders["telegram"] = realSenders.telegram) {
  const { chatId, ready } = await telegramSettings(user);
  if (!ready) throw new UserError("Save a bot token first.");
  if (!chatId) throw new UserError("Save the chat ID of the group first.");
  await checkTestLimit(user);
  const log = (values: Pick<typeof deliveryLog.$inferInsert, "status" | "error">) => db.insert(deliveryLog).values({ workspaceId: user.workspace.id, channel: "telegram", provider: "telegram", recipient: chatId, about: "test", ...values });
  try {
    await send(chatId, { title: "✅ Test message", lines: [`Sent by ${user.name || user.email} from the settings.`], actions: [] }, await telegramToken(user.workspace.id));
  } catch (err) {
    const said = (err as Error).message.slice(0, 500);
    await log({ status: "failed", error: said });
    throw inPlain(explain("telegram", said), said.replace(/^Telegram: /, ""));
  }
  await log({ status: "sent" });
  return "The message is in the group.";
}
