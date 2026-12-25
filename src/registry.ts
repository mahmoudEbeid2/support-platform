import { coreManifest } from "@/core/manifest";
import type { EventTypeDef, JobDef, KindDef, ModuleManifest, PermissionDef } from "@/core/modules/types";
import { chatManifest } from "@/modules/chat/manifest";
import { linksManifest } from "@/modules/links/manifest";
import { monitoringManifest } from "@/modules/monitoring/manifest";
import { ticketsManifest } from "@/modules/tickets/manifest";
import { vaultManifest } from "@/modules/vault/manifest";
import { worklogManifest } from "@/modules/worklog/manifest";

/** The only place that knows which modules exist. Core is always first and always on. */
export const modules: ModuleManifest[] = [coreManifest, monitoringManifest, ticketsManifest, worklogManifest, vaultManifest, chatManifest, linksManifest];

export const getModule = (key: string) => modules.find((m) => m.key === key);

export const permissionDefs = new Map<string, PermissionDef & { module: string }>(
  modules.flatMap((m) => m.permissions.map((p) => [p.key, { ...p, module: m.key }] as const)),
);

export const jobDefs = new Map<string, JobDef & { module: string }>(
  modules.flatMap((m) => m.jobs.map((j) => [j.key, { ...j, module: m.key }] as const)),
);

/** Everything people can choose to hear about. */
export const kindDefs = new Map<string, KindDef & { module: string }>(
  modules.flatMap((m) => Object.entries(m.kinds ?? {}).map(([key, k]) => [key, { ...k, module: m.key }] as const)),
);

export const eventDef = (module: string, type: string): EventTypeDef | undefined => getModule(module)?.events[type];
