import type { ModuleWorker } from "@/core/modules/types";
import { syncAutoTickets } from "./auto";
import { remindDue } from "./due";
import { cleanupUploads } from "./files";

export const ticketsWorker: ModuleWorker = {
  key: "tickets",
  handlers: {
    "tickets.due": ({ workspaceId }) => remindDue(workspaceId),
    "tickets.cleanup": ({ workspaceId }) => cleanupUploads(workspaceId),
  },
  loops: [{ name: "tickets", seconds: 10, run: (workspaceId) => syncAutoTickets(workspaceId) }],
};
