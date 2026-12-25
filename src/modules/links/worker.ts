import type { ModuleWorker } from "@/core/modules/types";
import { cleanupLinkFiles } from "./files";

export const linksWorker: ModuleWorker = { key: "links", handlers: { "links.cleanup": ({ workspaceId }) => cleanupLinkFiles(workspaceId) } };
