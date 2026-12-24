import { and, desc, eq, isNull } from "drizzle-orm";
import type { Executor, Tx } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { closeEvents, emitEvent } from "@/core/events/service";
import { getSettings } from "@/core/settings/service";
import { lifecycleOf } from "@/core/sites/constants";
import { sites } from "@/core/sites/schema";
import { localDay } from "@/core/validation";
import { workspaces } from "@/core/workspaces/schema";
import type { WorklogSettings } from "./config";
import { REMINDED, type RemindedType } from "./constants";
import { workLogEntries, workLogSiteSettings } from "./schema";
import { monthsBetween } from "./words";

/** After how many months each reminder comes on this site. 0 is never. */
export async function reminderMonths(ex: Executor, workspaceId: string, siteId: string): Promise<Record<RemindedType, number>> {
  const defaults = await getSettings<WorklogSettings>(ex, workspaceId, "worklog");
  const [own] = await ex.select().from(workLogSiteSettings).where(eq(workLogSiteSettings.siteId, siteId));
  return { design: own?.designMonths ?? defaults.designMonths, technical: own?.technicalMonths ?? defaults.technicalMonths };
}

/** Opens or closes the warnings of one site. Running it again changes nothing. */
export async function syncReminders(tx: Tx, workspaceId: string, siteId: string, now = new Date()) {
  const months = await reminderMonths(tx, workspaceId, siteId);
  const [site] = await tx.select({ createdAt: sites.createdAt, status: sites.status, stage: sites.stage, archivedAt: sites.archivedAt, timezone: workspaces.timezone }).from(sites).innerJoin(workspaces, eq(workspaces.id, sites.workspaceId)).where(eq(sites.id, siteId))
    // Two at the same time would warn twice.
    .for("no key update", { of: sites });
  if (!site) return;
  const today = localDay(now, site.timezone);
  for (const kind of REMINDED) {
    const [last] = await tx.select({ doneAt: workLogEntries.doneAt }).from(workLogEntries).where(and(eq(workLogEntries.siteId, siteId), eq(workLogEntries.type, kind))).orderBy(desc(workLogEntries.doneAt)).limit(1);
    const limit = months[kind];
    // Without any entry it counts from the day the site was added.
    const since = last?.doneAt ?? localDay(site.createdAt, site.timezone);
    const type = `worklog.${kind}_overdue`;
    if (!limit || monthsBetween(since, today) < limit) {
      await closeEvents(tx, { workspaceId, module: "worklog", types: [type], siteId });
    } else if (lifecycleOf(site) === "live") {
      const payload = { kind, months: limit, last: last?.doneAt ?? null };
      const [open] = await tx.select({ payload: events.payload }).from(events).where(and(eq(events.siteId, siteId), eq(events.type, type), isNull(events.resolvedAt)));
      if (open?.payload.months === payload.months && open.payload.last === payload.last) continue;
      // The words changed. Someone who turned it off and on again gets a new one too.
      await closeEvents(tx, { workspaceId, module: "worklog", types: [type], siteId });
      await emitEvent(tx, { workspaceId, module: "worklog", type, siteId, dedupeKey: `${type}:${crypto.randomUUID()}`, payload });
    }
  }
}
