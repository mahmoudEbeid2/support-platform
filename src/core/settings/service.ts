import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Executor } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { coreSettingsSchema, TWO_FACTOR_FOR, type CoreSettings } from "@/core/manifest";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { vaultProblem } from "@/core/secrets/crypto";
import { workspaceModules, workspaces, workspaceSettings } from "@/core/workspaces/schema";
import { getModule, modules } from "@/registry";

export async function getSettings<T>(ex: Executor, workspaceId: string, module: string): Promise<T> {
  const def = getModule(module)?.settings;
  if (!def) throw new Error(`Module ${module} has no settings`);
  const [row] = await ex
    .select({ data: workspaceSettings.data })
    .from(workspaceSettings)
    .where(and(eq(workspaceSettings.workspaceId, workspaceId), eq(workspaceSettings.namespace, module)));
  return def.schema.parse({ ...def.defaults, ...row?.data }) as T;
}

export const getCoreSettings = (ex: Executor, workspaceId: string) => getSettings<CoreSettings>(ex, workspaceId, "core");

export const isTimezone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** Without the defaults, so what is missing can be told apart from what is empty. */
const givenSettings = z.object({
  alertEmails: coreSettingsSchema.shape.alertEmails.unwrap().optional(),
  telegramChatId: coreSettingsSchema.shape.telegramChatId.unwrap().optional(),
  quietFrom: coreSettingsSchema.shape.quietFrom.unwrap().optional(),
  quietTo: coreSettingsSchema.shape.quietTo.unwrap().optional(),
});

export const workspaceInput = z.object({
  name: z.string().trim().min(1).max(100),
  timezone: z.string().trim().refine(isTimezone, "Unknown timezone"),
  settings: givenSettings,
});

/** What isn't given stays as it is. */
export async function updateWorkspaceSettings(user: CurrentUser, input: z.input<typeof workspaceInput>) {
  authorize(user, "core.settings.manage");
  const { name, timezone, settings: given } = workspaceInput.parse(input);
  const workspaceId = user.workspace.id;
  await db.transaction(async (tx) => {
    const old = await getCoreSettings(tx, workspaceId);
    const settings = coreSettingsSchema.parse({ ...old, ...given });
    const before = { ...old, name: user.workspace.name, timezone: user.workspace.timezone };
    await tx.update(workspaces).set({ name, timezone }).where(eq(workspaces.id, workspaceId));
    await tx
      .insert(workspaceSettings)
      .values({ workspaceId, namespace: "core", data: settings })
      .onConflictDoUpdate({
        target: [workspaceSettings.workspaceId, workspaceSettings.namespace],
        set: { data: settings, updatedAt: new Date() },
      });
    await logUserAction(tx, user, {
      action: "settings.update",
      target: { type: "workspace", id: workspaceId, name },
      data: diff(before, { name, timezone, ...settings }),
    });
  });
}

/** Who has to sign in with a second step. Whoever needs it and has none sets it up on the next page they open. */
export async function setTwoFactorFor(user: CurrentUser, input: unknown) {
  if (!user.isOwner) throw new ForbiddenError("Only an Owner can change this.");
  const twoFactorFor = z.enum(TWO_FACTOR_FOR).parse(input);
  if (twoFactorFor !== "none" && vaultProblem()) throw new UserError("Nobody can set up 2FA yet: VAULT_KEY is missing on the server.");
  const workspaceId = user.workspace.id;
  await db.transaction(async (tx) => {
    const old = await getCoreSettings(tx, workspaceId);
    if (old.twoFactorFor === twoFactorFor) return;
    const data = { ...old, twoFactorFor };
    await tx.insert(workspaceSettings).values({ workspaceId, namespace: "core", data }).onConflictDoUpdate({ target: [workspaceSettings.workspaceId, workspaceSettings.namespace], set: { data, updatedAt: new Date() } });
    await logUserAction(tx, user, { action: "settings.two_factor", target: { type: "workspace", id: workspaceId, name: user.workspace.name }, data: diff({ twoFactorFor: old.twoFactorFor }, { twoFactorFor }) });
  });
}

/** Settings of a module, checked by the schema in its manifest. */
export async function updateModuleSettings(user: CurrentUser, module: string, input: unknown) {
  authorize(user, "core.settings.manage");
  const def = getModule(module);
  if (module === "core" || !def?.settings) throw new UserError("Unknown module.");
  const data = def.settings.schema.parse(input) as Record<string, unknown>;
  const workspaceId = user.workspace.id;
  await db.transaction(async (tx) => {
    const before = await getSettings<Record<string, unknown>>(tx, workspaceId, module);
    await tx
      .insert(workspaceSettings)
      .values({ workspaceId, namespace: module, data })
      .onConflictDoUpdate({
        target: [workspaceSettings.workspaceId, workspaceSettings.namespace],
        set: { data, updatedAt: new Date() },
      });
    await logUserAction(tx, user, {
      action: "module.settings_change",
      target: { type: "module", id: module, name: def.name },
      data: diff(before, data),
    });
  });
}

export async function listModules(user: CurrentUser) {
  authorize(user, "core.settings.manage");
  return modules.filter((m) => m.key !== "core").map((m) => ({ key: m.key, name: m.name, enabled: user.enabledModules.has(m.key) }));
}

export async function setModuleEnabled(user: CurrentUser, module: string, enabled: boolean) {
  authorize(user, "core.settings.manage");
  if (module === "core" || !getModule(module)) throw new UserError("Unknown module.");
  await db.transaction(async (tx) => {
    await tx
      .update(workspaceModules)
      .set({ enabled })
      .where(and(eq(workspaceModules.workspaceId, user.workspace.id), eq(workspaceModules.module, module)));
    await logUserAction(tx, user, {
      action: enabled ? "module.enable" : "module.disable",
      target: { type: "module", id: module, name: module },
    });
  });
}
