import { and, eq, isNull, sql } from "drizzle-orm";
import type { Tx } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { isSilent } from "@/core/events/silent";
import { closeEvents, emitEvent } from "@/core/events/service";
import { daysLeft } from "./duration";
import type { RenewAt } from "./providers/service";
import { expiryKind } from "./severity";
import { expiryState, incidents, type domainInfo, type renewals } from "./schema";

export { daysLeft };

export type ExpirySource = "rdap" | "whois" | "manual";

/**
 * The date we believe for a domain: the registry's answer, else the one typed by
 * hand. While lookups fail, a later manual date wins over old registry data.
 */
export function effectiveExpiry(info: Pick<typeof domainInfo.$inferSelect, "expiresAt" | "manualExpiresAt" | "source" | "error"> | null | undefined) {
  if (!info) return null;
  const { expiresAt, manualExpiresAt: manual } = info;
  if (expiresAt && !(info.error && manual && manual > expiresAt)) return { expiresAt, source: (info.source ?? "whois") as ExpirySource };
  return manual ? { expiresAt: manual, source: "manual" as const } : null;
}

export interface ExpiryItem {
  workspaceId: string;
  kind: "domain" | "ssl" | "renewal";
  /** Registrable domain, site id or renewal id. */
  id: string;
  siteId: string | null;
  name: string;
  expiresAt: Date;
  source: ExpirySource | "certificate";
  /** Of a domain: goes into the alert. */
  renewAt?: RenewAt;
  /** Days before the date. */
  thresholds: number[];
}

export const renewalItem = (r: typeof renewals.$inferSelect, thresholds: number[]): ExpiryItem => ({
  workspaceId: r.workspaceId, kind: "renewal", id: r.id, siteId: r.siteId, name: r.name, expiresAt: r.renewsAt, source: "manual", thresholds,
});

const TYPES = ["monitoring.expiry_soon", "monitoring.expiry_urgent"];
const incidentKind = (i: Pick<ExpiryItem, "kind" | "id">) => (i.kind === "renewal" ? `expiry_renewal:${i.id}` : `expiry_${i.kind}`);

async function closeExpired(tx: Tx, item: Pick<ExpiryItem, "kind" | "id" | "siteId">, now: Date) {
  if (!item.siteId) return;
  await tx
    .update(incidents)
    .set({ resolvedAt: now })
    .where(and(eq(incidents.siteId, item.siteId), eq(incidents.kind, incidentKind(item)), isNull(incidents.resolvedAt)));
}

/** Forget an item: removed, or its date was only corrected. */
export async function clearExpiry(tx: Tx, item: Pick<ExpiryItem, "workspaceId" | "kind" | "id" | "siteId">, now: Date) {
  await tx
    .delete(expiryState)
    .where(and(eq(expiryState.workspaceId, item.workspaceId), eq(expiryState.kind, item.kind), eq(expiryState.refId, item.id)));
  await closeEvents(tx, { workspaceId: item.workspaceId, module: "monitoring", types: TYPES, payload: { kind: item.kind, id: item.id } });
  await closeExpired(tx, item, now);
}

/** Sends each threshold once, one alert a day after expiry, and "Renewed" when the date moves forward. */
export async function applyExpiry(tx: Tx, item: ExpiryItem, now: Date) {
  const { workspaceId, kind, id, siteId, expiresAt } = item;
  const base = { workspaceId, siteId: siteId ?? undefined, module: "monitoring" };
  const ref = { kind, id };
  const where = and(eq(expiryState.workspaceId, workspaceId), eq(expiryState.kind, kind), eq(expiryState.refId, id));
  // The date is known from now on. The next normal run says what there is to say about it.
  if (isSilent()) return void (await tx.insert(expiryState).values({ workspaceId, kind, refId: id, expiresAt, source: item.source }).onConflictDoNothing());
  const [state] = await tx.select().from(expiryState).where(where).for("update");
  const find = (payload: Record<string, unknown>) =>
    tx
      .select({ ackedBy: events.ackedBy })
      .from(events)
      .where(
        and(
          eq(events.workspaceId, workspaceId),
          eq(events.module, "monitoring"),
          sql`${events.type} in ('monitoring.expiry_soon', 'monitoring.expiry_urgent')`,
          sql`${events.payload} @> ${JSON.stringify({ ...ref, ...payload })}::jsonb`,
        ),
      );
  const payload = { ...ref, name: item.name, source: item.source, expiresAt: expiresAt.toISOString() };

  if (state && state.expiresAt.getTime() !== expiresAt.getTime()) {
    await closeEvents(tx, { workspaceId, module: "monitoring", types: TYPES, payload: ref });
    await closeExpired(tx, item, now);
    // Another source with another date isn't a renewal.
    const renewed = expiresAt > state.expiresAt && state.source === item.source;
    // Certificates renew by themselves all the time: only say it after a warning.
    if (renewed && (kind !== "ssl" || (await find({ expiresAt: state.expiresAt.toISOString() })).length > 0)) {
      await emitEvent(tx, { ...base, type: "monitoring.expiry_renewed", dedupeKey: `renewed:${kind}:${id}:${expiresAt.toISOString()}`, payload });
    }
  }
  const values = { expiresAt, source: item.source };
  await tx
    .insert(expiryState)
    .values({ workspaceId, kind, refId: id, ...values })
    .onConflictDoUpdate({ target: [expiryState.workspaceId, expiryState.kind, expiryState.refId], set: values });

  const days = daysLeft(expiresAt, now);
  const expired = expiresAt <= now;
  let step: string;
  if (expired) {
    // The SSL check reports an expired certificate as invalid, with its own daily reminder.
    if (kind === "ssl") return;
    if (siteId) {
      await tx
        .insert(incidents)
        .values({ workspaceId, siteId, kind: incidentKind(item), cause: `${item.name} expired`, startedAt: expiresAt })
        .onConflictDoNothing();
    }
    if ((await find({ expiresAt: payload.expiresAt, expired: true })).some((e) => e.ackedBy)) return;
    step = `expired+${-days}`;
  } else {
    // Only the nearest one: a new site with 5 days left gets one alert, not four.
    const threshold = item.thresholds.filter((t) => days <= t).sort((a, b) => a - b)[0];
    if (!threshold) return;
    step = String(threshold);
  }
  const dedupeKey = `expiry:${kind}:${id}:${payload.expiresAt}:${step}`;
  const [sent] = await tx.select({ id: events.id }).from(events).where(and(eq(events.workspaceId, workspaceId), eq(events.dedupeKey, dedupeKey)));
  if (sent) return;
  // The new alert replaces the previous one in the open list.
  await closeEvents(tx, { workspaceId, module: "monitoring", types: TYPES, payload: ref });
  await emitEvent(tx, {
    ...base,
    type: `monitoring.${expiryKind(days)}`,
    dedupeKey,
    payload: { ...payload, daysLeft: days, expired, ...(item.renewAt && { renewAt: item.renewAt }) },
  });
}
