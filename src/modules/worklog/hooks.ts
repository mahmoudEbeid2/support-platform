import { eq, inArray } from "drizzle-orm";
import type { ModuleHooks } from "@/core/modules/types";
import { workLogEntries, workLogSiteSettings } from "./schema";
import { recordWork } from "./service";

export const worklogHooks: ModuleHooks = {
  key: "worklog", workDone: recordWork,
  siteData: {
    rows: ({ id }) => [
      { table: workLogEntries, where: eq(workLogEntries.siteId, id), what: "Work log entries" },
      { table: workLogSiteSettings, where: eq(workLogSiteSettings.siteId, id) },
    ],
  },
  ticketsDeleted: (tx, ids) => tx.update(workLogEntries).set({ ticketId: null, ticketNumber: null }).where(inArray(workLogEntries.ticketId, ids)),
};
