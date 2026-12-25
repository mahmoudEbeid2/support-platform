import type { ModuleWorker } from "@/core/modules/types";
import { cleanupChatFiles } from "./files";

export const chatWorker: ModuleWorker = { key: "chat", handlers: { "chat.cleanup": ({ workspaceId }) => cleanupChatFiles(workspaceId) } };
