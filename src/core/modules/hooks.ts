import { and, eq } from "drizzle-orm";
import type { Tx } from "@/core/db/client";
import { workspaceModules } from "@/core/workspaces/schema";
import { moduleHooks } from "@/hooks";
import type { ModuleHooks } from "./types";

type Name = Exclude<keyof ModuleHooks, "key" | "siteData" | "ticketsDeleted">;
type Args<N extends Name> = NonNullable<ModuleHooks[N]> extends (tx: Tx, ...args: infer A) => unknown ? A : never;

/** Tells every module, also those that are off: for what must not leave anything behind. */
export async function tellAll(name: "ticketsDeleted", tx: Tx, ids: string[]) {
  for (const hooks of moduleHooks) await hooks[name]?.(tx, ids);
}

/** Tells the other modules. Their work is part of the same transaction. */
export async function runHooks<N extends Name>(tx: Tx, workspaceId: string, name: N, ...args: Args<N>) {
  const on = await tx.select({ key: workspaceModules.module }).from(workspaceModules).where(and(eq(workspaceModules.workspaceId, workspaceId), eq(workspaceModules.enabled, true)));
  for (const hooks of moduleHooks) {
    const run = hooks[name] as ((tx: Tx, ...a: Args<N>) => Promise<void>) | undefined;
    if (run && on.some((m) => m.key === hooks.key)) await run(tx, ...args);
  }
}
