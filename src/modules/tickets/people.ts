import { and, asc, eq, exists, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { rolePermissions, roles } from "@/core/permissions/schema";
import type { Responsibility } from "@/core/sites/constants";
import { siteAccess, sites } from "@/core/sites/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import type { TicketType } from "./constants";

export interface Person { id: string; name: string; email: string }

/** Everyone who can open the tickets of a site. The same rule as `can(user, "tickets.read", { siteId })`, for all members at once. */
export async function ticketPeople(ex: Executor, workspaceId: string, siteId: string | null): Promise<(Person & { isOwner: boolean })[]> {
  const holds = exists(ex.select({ one: sql`1` }).from(rolePermissions).where(and(eq(rolePermissions.roleId, roles.id), eq(rolePermissions.permission, "tickets.read"))));
  const reaches = siteId
    ? exists(
        ex.select({ one: sql`1` }).from(sites).leftJoin(siteAccess, and(eq(siteAccess.siteId, sites.id), eq(siteAccess.userId, users.id)))
          .where(and(eq(sites.id, siteId), isNull(sites.archivedAt), or(isNotNull(siteAccess.id), eq(sites.clientId, workspaceMembers.clientId)))),
      )
    : sql`false`;
  const rows = await ex
    .select({ id: users.id, name: users.name, email: users.email, isOwner: roles.isOwner })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.status, "active"), isNull(users.disabledAt), or(eq(roles.isOwner, true), and(holds, or(eq(roles.siteScope, "all"), reaches)))))
    .orderBy(asc(workspaceMembers.createdAt), asc(users.email));
  return rows.map((r) => ({ ...r, name: r.name || r.email }));
}

const RESPONSIBLE: Record<TicketType, Responsibility | null> = { design: "design", technical: "technical", domain: "technical", content: "content", other: null };

/** Who gets a new ticket: the person responsible for this kind of work on the site, then the owner of the site, then an Owner of the workspace. */
export async function routeTicket(ex: Executor, workspaceId: string, siteId: string | null, type: TicketType, people?: Awaited<ReturnType<typeof ticketPeople>>): Promise<string | null> {
  people ??= await ticketPeople(ex, workspaceId, siteId);
  if (siteId) {
    const wanted = [RESPONSIBLE[type], "owner" as const].filter((r) => r !== null);
    const team = await ex
      .select({ userId: siteAccess.userId, responsibility: siteAccess.responsibility })
      .from(siteAccess)
      .where(and(eq(siteAccess.siteId, siteId), inArray(siteAccess.responsibility, wanted)))
      .orderBy(asc(siteAccess.createdAt), asc(siteAccess.id));
    for (const r of wanted) {
      const found = team.find((t) => t.responsibility === r && people.some((p) => p.id === t.userId));
      if (found) return found.userId;
    }
  }
  return people.find((p) => p.isOwner)?.id ?? null;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "@Rahma Ali". The longest name first, so "@Rahma Ali" is not "@Rahma". */
export function mentionPattern(names: string[]) {
  const known = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  return known.length ? new RegExp(`(?<![\\p{L}\\p{N}._%+-])@(${known.map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "giu") : null;
}

export function findMentions(text: string, people: Person[]) {
  // What is inside code is not said to anyone.
  const said = text.replace(/```[\s\S]*?(```|$)|`[^`\n]*`/g, " ");
  const names = [...said.matchAll(mentionPattern(people.map((p) => p.name)) ?? /$^/g)].map((m) => m[1]!.toLowerCase());
  return people.filter((p) => names.includes(p.name.toLowerCase())).map((p) => p.id);
}
