import type { ModuleWorker } from "@/core/modules/types";
import { cleanupLinkFiles } from "./files";
import { checkLinks, checkStaging, type Probe } from "./health";

/** `probe`: how the monitoring module looks at an address. */
export const linksWorker = (probe: Probe): ModuleWorker => ({
  key: "links",
  handlers: { "links.staging": (ctx) => checkStaging(ctx, probe), "links.health": (ctx) => checkLinks(ctx), "links.cleanup": ({ workspaceId }) => cleanupLinkFiles(workspaceId) },
});
