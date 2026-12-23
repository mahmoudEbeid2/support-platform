import { eq } from "drizzle-orm";
import { loadCurrentUser } from "@/core/auth/context";
import { db } from "@/core/db/client";
import type { SystemRoleKey } from "@/core/modules/types";
import { testOutbox } from "@/core/notifications/send";
import type { CurrentUser } from "@/core/permissions/can";
import { createSite } from "@/core/sites/service";
import { users, workspaceMembers } from "@/core/users/schema";
import { createWorkspace, getSystemRole } from "@/core/workspaces/service";

let n = 0;
export const unique = (prefix: string) => `${prefix}-${process.pid}-${Date.now().toString(36)}-${++n}`;

export async function addMember(workspaceId: string, roleId: string, extra: { clientId?: string; passwordHash?: string } = {}) {
  const [user] = await db.insert(users).values({ email: `${unique("user")}@example.com`, passwordHash: extra.passwordHash }).returning();
  const [member] = await db.insert(workspaceMembers).values({ workspaceId, userId: user!.id, roleId, clientId: extra.clientId }).returning();
  return { user: user!, member: member!, ctx: (await loadCurrentUser(user!.id))! };
}

export async function setupWorkspace() {
  const workspace = await createWorkspace(db, { name: "Test", slug: unique("ws") });
  const role = (key: SystemRoleKey) => getSystemRole(db, workspace.id, key);
  const owner = await addMember(workspace.id, (await role("owner")).id);
  const add = async (key: SystemRoleKey, extra = {}) => addMember(workspace.id, (await role(key)).id, extra);
  return { workspace, role, owner, add };
}

export const reload = async (u: CurrentUser) => (await loadCurrentUser(u.id))!;

export const sessionVersion = async (userId: string) =>
  (await db.select({ v: users.sessionVersion }).from(users).where(eq(users.id, userId)))[0]!.v;

export const siteData = (domain: string, extra = {}) => ({
  name: domain,
  domain,
  url: `https://${domain}/`,
  clientId: null as string | null,
  sitemapUrl: null,
  externalId: null,
  ...extra,
});

export const addSite = (user: CurrentUser, domain: string, extra = {}) => createSite(user, siteData(domain, extra));

/** The token in the last email that was "sent". */
export const lastToken = () => new URL(testOutbox.at(-1)!.actions![0]!.href).searchParams.get("token")!;
