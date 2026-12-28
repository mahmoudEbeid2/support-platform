import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Tx } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { closeEvents } from "@/core/events/service";
import type { ModuleHooks } from "@/core/modules/types";
import { BLOCKED, DOWN_KINDS } from "./checks/meta";
import { baselines, checkState, incidents, reachChecks, siteState, snapshots } from "./schema";
import { siteData } from "./site-data";

/**
 * Nobody was told about what broke while the site wasn't live. That is closed
 * here, so what is still broken at the next check alerts like something new.
 */
async function siteLive(tx: Tx, { id: siteId, workspaceId }: { id: string; workspaceId: string }, { fresh }: { fresh: boolean }) {
  // The checks write under the same lock.
  await tx.select({ id: siteState.siteId }).from(siteState).where(eq(siteState.siteId, siteId)).for("update");
  // The next hourly run takes new ones.
  if (fresh) {
    await tx.delete(baselines).where(eq(baselines.siteId, siteId));
    // The pages of before are not the pages of now. The right contact info itself is written by people, so it stays.
    await tx.delete(snapshots).where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, "contact")));
  }

  const now = new Date();
  const open = await tx.select({ type: events.type, payload: events.payload }).from(events).where(and(eq(events.siteId, siteId), eq(events.module, "monitoring"), eq(events.quiet, true), isNull(events.resolvedAt)));
  if (!open.length) return;
  const wasDown = open.some((e) => e.type === "monitoring.site_down");
  const wasBlocked = open.some((e) => e.type === "monitoring.site_blocked");
  const kinds = [...new Set([...open.flatMap((e) => (e.payload.check ? [String(e.payload.check)] : [])), ...(wasDown ? DOWN_KINDS : []), ...(wasBlocked ? [BLOCKED] : [])])];
  const about = { workspaceId, siteId, module: "monitoring" };
  await tx.update(events).set({ resolvedAt: now }).where(and(eq(events.siteId, siteId), eq(events.module, "monitoring"), eq(events.quiet, true), isNull(events.resolvedAt)));
  if (!kinds.length) return;
  for (const check of kinds) await closeEvents(tx, { ...about, types: ["monitoring.check_failing", "monitoring.check_critical"], payload: { check } });
  await tx.update(incidents).set({ resolvedAt: now }).where(and(eq(incidents.siteId, siteId), inArray(incidents.kind, kinds), isNull(incidents.resolvedAt)));
  await tx.update(checkState).set({ status: "unknown", since: now, consecutiveFailures: 0 }).where(and(eq(checkState.siteId, siteId), inArray(checkState.check, kinds as (typeof checkState.$inferSelect)["check"][]), eq(checkState.status, "failing")));
  if (wasDown || wasBlocked) await tx.update(siteState).set({ ...(wasDown && { downSince: null }), ...(wasBlocked && { blockedSince: null }), status: "unknown" }).where(eq(siteState.siteId, siteId));
}

export const monitoringHooks: ModuleHooks = { key: "monitoring", siteLive, siteData, ticketsDeleted: (tx, ids) => tx.update(reachChecks).set({ ticketId: null }).where(inArray(reachChecks.ticketId, ids)) };
