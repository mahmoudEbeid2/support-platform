import { and, asc, count, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { isUniqueViolation } from "@/core/db/errors";
import { UserError } from "@/core/errors";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { email, emptyToNull, optionalText } from "@/core/validation";
import { clients } from "./schema";

/** Keeps Arabic and other letters, so names in any script get a slug. */
export const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/ı/g, "i")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");

/** Limited roles only see the clients of sites they can reach. */
export async function listClients(user: CurrentUser) {
  authorize(user, "core.clients.read");
  const perClient = db
    .select({ clientId: sites.clientId, n: count().as("n") })
    .from(sites)
    .where(and(siteScope(user), isNull(sites.archivedAt)))
    .groupBy(sites.clientId)
    .as("per_client");
  const rows = await db
    .select({ client: clients, sites: perClient.n })
    .from(clients)
    .leftJoin(perClient, eq(perClient.clientId, clients.id))
    .where(and(eq(clients.workspaceId, user.workspace.id), isNull(clients.archivedAt)))
    .orderBy(asc(clients.name));
  const seesNotes = can(user, "core.clients.manage");
  return rows
    .filter((r) => user.siteScope === "all" || r.sites)
    .map((r) => ({ ...r.client, notes: seesNotes ? r.client.notes : "", sites: r.sites ?? 0 }));
}

export async function getClient(user: CurrentUser, clientId: string) {
  const client = (await listClients(user)).find((c) => c.id === clientId);
  if (!client) throw new UserError("Client not found.");
  return client;
}

export const clientInput = z.object({
  name: z.string().trim().min(1, "Enter a name").max(120),
  slug: z.string().trim().max(60).default(""),
  contactEmail: z.preprocess(emptyToNull, email.nullable()),
  externalId: optionalText,
  notes: z.string().trim().max(10_000).default(""),
});

export async function saveClient(user: CurrentUser, clientId: string | null, input: z.input<typeof clientInput>) {
  authorize(user, "core.clients.manage");
  const parsed = clientInput.parse(input);
  const data = { ...parsed, slug: slugify(parsed.slug || parsed.name) };
  if (!data.slug) throw new UserError("Enter a slug.");
  try {
    return await db.transaction(async (tx) => {
      if (!clientId) {
        const [row] = await tx.insert(clients).values({ ...data, workspaceId: user.workspace.id }).returning();
        await logUserAction(tx, user, { action: "client.create", target: { type: "client", id: row!.id, name: row!.name } });
        return row!;
      }
      const where = and(eq(clients.id, clientId), eq(clients.workspaceId, user.workspace.id));
      const [before] = await tx.select().from(clients).where(where);
      if (!before) throw new UserError("Client not found.");
      const [row] = await tx.update(clients).set(data).where(where).returning();
      await logUserAction(tx, user, {
        action: "client.update",
        target: { type: "client", id: row!.id, name: row!.name },
        data: diff(before, data),
      });
      return row!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`The slug "${data.slug}" is already used.`);
    throw err;
  }
}

/** Soft delete. Blocked while the client still has live sites. */
export async function archiveClient(user: CurrentUser, clientId: string) {
  authorize(user, "core.clients.manage");
  await db.transaction(async (tx) => {
    const where = and(eq(clients.id, clientId), eq(clients.workspaceId, user.workspace.id), isNull(clients.archivedAt));
    const [client] = await tx.select().from(clients).where(where);
    if (!client) throw new UserError("Client not found.");
    const [live] = await tx
      .select({ n: count() })
      .from(sites)
      .where(and(eq(sites.clientId, clientId), isNull(sites.archivedAt)));
    if (live!.n) throw new UserError("Move or archive this client's sites first.");
    await tx.update(clients).set({ archivedAt: new Date() }).where(where);
    await logUserAction(tx, user, { action: "client.archive", target: { type: "client", id: clientId, name: client.name } });
  });
}
