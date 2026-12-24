import { and, asc, eq, inArray } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { peopleWho, type Member, type Person } from "@/core/recipients/people";
import type { Responsibility } from "@/core/sites/constants";
import { siteAccess } from "@/core/sites/schema";
import type { TicketType } from "./constants";
import { mentionPattern } from "./people-names";

export type { Person };

/** Everyone who can open the tickets of a site. */
export const ticketPeople = (ex: Executor, workspaceId: string, siteId: string | null): Promise<Member[]> => peopleWho(ex, workspaceId, "tickets.read", siteId);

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

export function findMentions(text: string, people: Person[]) {
  // What is inside code is not said to anyone.
  const said = text.replace(/```[\s\S]*?(```|$)|`[^`\n]*`/g, " ");
  const names = [...said.matchAll(mentionPattern(people.map((p) => p.name)) ?? /$^/g)].map((m) => m[1]!.toLowerCase());
  return people.filter((p) => names.includes(p.name.toLowerCase())).map((p) => p.id);
}
