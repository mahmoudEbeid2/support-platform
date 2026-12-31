import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { addToInbox } from "@/core/inbox/service";
import { tellOver } from "@/core/inbox/signal";
import type { EventRecord, RenderedEvent, Severity } from "@/core/modules/types";
import type { EmailProvider } from "@/core/notifications/email/config";
import { LIVE_ONLY, type TicketType } from "@/core/notifications/categories";
import { quietUntil } from "@/core/notifications/quiet";
import { routeNews, type Routed } from "@/core/notifications/rules/route";
import { eventEscalations } from "@/core/notifications/schema";
import { appUrl } from "@/core/notifications/send";
import { pushRecipients } from "@/core/push/devices";
import { alertList } from "@/core/recipients/resolve";
import { getCoreSettings } from "@/core/settings/service";
import { showPages, type PageFinding } from "@/core/pages/findings";
import { isLive } from "@/core/sites/live";
import { sites } from "@/core/sites/schema";
import { workspaces } from "@/core/workspaces/schema";
import { isSilent } from "./silent";
import { eventDef, kindDefs } from "@/registry";
import { events, notifications } from "./schema";

export type Recipient = Pick<typeof notifications.$inferInsert, "channel" | "recipient" | "reason">;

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
  /** Instead of the people in the notification rules. */
  to?: Recipient[];
  /** Not before this. */
  sendAt?: Date;
  /** With `to`: the end of the quiet hours, when they are on. */
  held?: Date | null;
  /** Who did it. They don't need to hear about it. */
  except?: string;
}

/**
 * Writes the event and queues its notifications together. Pass the open
 * transaction that changed the state. Returns false for a duplicate.
 */
export async function emitEvent(ex: Executor, { onlyProvider, to, sendAt, held, except, ...e }: NewEvent): Promise<boolean> {
  const def = eventDef(e.module, e.type);
  if (!def) throw new Error(`Unknown event type: ${e.module}/${e.type}`);
  const payload = e.payload ?? {};
  const severity = resolve(def.severity, payload);
  const kind = def.kind && resolve(def.kind, payload);
  return ex.transaction(async (tx) => {
    const quiet = !to && (isSilent() || !!e.siteId && !!kind && LIVE_ONLY.includes(kindDefs.get(kind)!.category) && !(await isLive(tx, e.siteId)));
    const [row] = await tx
      .insert(events)
      .values({ ...e, severity, payload, quiet })
      .onConflictDoNothing({ target: [events.workspaceId, events.dedupeKey] })
      .returning();
    if (!row) return false;
    if (to) {
      await queue(tx, row, to.filter((r) => !onlyProvider || r.channel === "email"), { onlyProvider, sendAt, held });
      return true;
    }
    if (!kind || quiet) return true;
    const routed = await routeNews(tx, {
      workspaceId: e.workspaceId, siteId: e.siteId ?? null, kind, severity, weight: def.weight && resolve(def.weight, payload), permission: def.readPermission, except,
      daysLeft: typeof payload.daysLeft === "number" ? payload.daysLeft : undefined,
      ticketType: payload.ticketType as TicketType | undefined,
      alsoSiteIds: Array.isArray(payload.siteIds) ? payload.siteIds.map(String) : undefined,
    });
    await deliver(tx, row, kind, routed, { sendAt });
    if (def.ackPermission && routed.escalations.length) {
      await tx.insert(eventEscalations).values(routed.escalations.map((x) => ({ workspaceId: e.workspaceId, eventId: row.id, ruleId: x.ruleId, dueAt: new Date(Date.now() + x.minutes * 60_000) }))).onConflictDoNothing();
    }
    return true;
  });
}

const resolve = <T extends string>(v: T | ((payload: Record<string, unknown>) => T), payload: Record<string, unknown>): T => (typeof v === "function" ? v(payload) : v);
type EventRow = typeof events.$inferSelect;

/** Only critical news leaves the app during the quiet hours. Null: send it now. */
export async function heldUntil(ex: Executor, workspaceId: string, severity: Severity, now = new Date()) {
  if (severity === "critical") return null;
  const { quietFrom, quietTo } = await getCoreSettings(ex, workspaceId);
  if (!quietFrom || !quietTo) return null;
  const [w] = await ex.select({ timezone: workspaces.timezone }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return quietUntil(now, w!.timezone, quietFrom, quietTo);
}

async function queue(tx: Executor, e: EventRow, to: Recipient[], o: { onlyProvider?: EmailProvider; sendAt?: Date; held?: Date | null; escalated?: boolean } = {}) {
  if (!to.length) return;
  const nextAttemptAt = o.held && (!o.sendAt || o.held > o.sendAt) ? o.held : o.sendAt;
  await tx
    .insert(notifications)
    .values(to.map((r) => ({ ...r, workspaceId: e.workspaceId, eventId: e.id, onlyProvider: o.onlyProvider, nextAttemptAt, heldUntil: o.held, escalated: o.escalated })))
    .onConflictDoNothing();
}

/** Hands an event to the people the rules found: in the app at once, and to the outbox for the rest. */
export async function deliver(tx: Executor, e: EventRow, kind: string, to: Omit<Routed, "escalations">, o: { sendAt?: Date; escalated?: boolean; /** Also in the quiet hours. */ now?: boolean } = {}) {
  const out: Recipient[] = [...to.emails.map((recipient) => ({ channel: "email" as const, recipient, reason: to.why?.[recipient] })), ...to.chats.map((recipient) => ({ channel: "telegram" as const, recipient })), ...(await pushRecipients(tx, e.workspaceId, to.pushes))];
  if (out.length) await queue(tx, e, out, { ...o, held: o.now ? null : await heldUntil(tx, e.workspaceId, e.severity) });
  if (!to.inApp.length) return;
  const def = eventDef(e.module, e.type)!;
  const [w] = await tx.select({ timezone: workspaces.timezone }).from(workspaces).where(eq(workspaces.id, e.workspaceId));
  const [site] = e.siteId ? await tx.select({ id: sites.id, name: sites.name, domain: sites.domain }).from(sites).where(eq(sites.id, e.siteId)) : [];
  const { title, lines, pages } = renderEvent(e.module, { ...e, site: site ?? null }, w!.timezone);
  const about = pages?.shown.map((p) => (p.note ? `${p.name}: ${p.note}` : p.name)) ?? [];
  if (pages?.more) about.push(`and ${pages.more.count} more`);
  await addToInbox(tx, to.inApp.map((p) => ({
    workspaceId: e.workspaceId, userId: p.id, permission: def.readPermission, siteId: e.siteId, eventId: e.id, kind, category: kindDefs.get(kind)!.category, severity: e.severity,
    title: `${o.escalated ? "Nobody is on it yet: " : ""}${withoutIcon(title)}`, body: [lines[0], ...about, ...lines.slice(1)].filter(Boolean).join(" · ").slice(0, 300),
    href: def.path?.(e) ?? (e.siteId ? `/sites/${e.siteId}` : "/dashboard"),
  })));
}

const ICON = /^\p{Extended_Pictographic}\uFE0F?\s*/u;
/** The icon is for email and Telegram. */
export const withoutIcon = (title: string) => title.replace(ICON, "");

/** Resolves events whose problem is over: they leave the open list, acknowledged or not. */
export async function closeEvents(
  ex: Executor,
  e: { workspaceId: string; module: string; types: string[]; siteId?: string; payload?: Record<string, unknown> },
) {
  const over = await ex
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
    )
    .returning({ id: events.id });
  await tellOver(ex, e.workspaceId, over.map((o) => o.id));
}

/** For what goes to the alert list and nobody else, such as a test. */
export async function alertRecipients(ex: Executor, workspaceId: string): Promise<Recipient[]> {
  const { emails, chats } = await alertList(ex, workspaceId);
  return [...emails.map((recipient) => ({ channel: "email" as const, recipient, reason: "The alert list" })), ...chats.map((recipient) => ({ channel: "telegram" as const, recipient }))];
}

export function renderEvent(module: string, event: EventRecord, timezone: string): RenderedEvent {
  const def = eventDef(module, event.type);
  // The type may have been removed from code since the event was written.
  if (!def) return { title: event.type, lines: [JSON.stringify(event.payload)], actions: [] };
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  const rendered = def.render(event, { link: appUrl, date: (d) => fmt.format(d).replace(",", "") });
  const shown = showPages((event.payload.pages ?? []) as PageFinding[]);
  if (!shown.length) return rendered;
  const count = Number(event.payload.pagesTotal ?? shown.length) - shown.length;
  const siteId = event.site?.id ?? null;
  return { ...rendered, pages: { shown, ...(count > 0 && { more: { count, href: appUrl(def.path?.({ ...event, siteId }) ?? (siteId ? `/sites/${siteId}` : "/dashboard")) } }) } };
}
