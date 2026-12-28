import { asc, eq } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { peopleWho, type Member, type Person } from "@/core/recipients/people";
import { responsibilitiesOf, type Responsibility } from "@/core/sites/constants";
import { siteAccess } from "@/core/sites/schema";
import type { TicketType } from "./constants";

export type { Person };

/** Everyone who can open the tickets of a site. */
export const ticketPeople = (ex: Executor, workspaceId: string, siteId: string | null): Promise<Member[]> => peopleWho(ex, workspaceId, "tickets.read", siteId);

const RESPONSIBLE: Record<TicketType, Responsibility | null> = { design: "design", technical: "technical", domain: "technical", content: "content", other: null };

/** Who gets a new ticket: the person responsible for this kind of work on the site, then the owner of the site, then an Owner of the workspace. */
export const routeTicket = async (...a: Parameters<typeof findRoute>) => (await findRoute(...a)).id;

/** `anyone`: nobody is responsible for it, so it went to an Owner. The other Owners should know too. */
export async function findRoute(ex: Executor, workspaceId: string, siteId: string | null, type: TicketType, people?: Member[]): Promise<{ id: string | null; anyone: boolean }> {
  people ??= await ticketPeople(ex, workspaceId, siteId);
  if (siteId) {
    const wanted = [RESPONSIBLE[type], "owner" as const].filter((r) => r !== null);
    const team = await ex
      .select({ userId: siteAccess.userId, responsibility: siteAccess.responsibility, responsibilities: siteAccess.responsibilities })
      .from(siteAccess)
      .where(eq(siteAccess.siteId, siteId))
      .orderBy(asc(siteAccess.createdAt), asc(siteAccess.id));
    for (const r of wanted) {
      const found = team.find((t) => responsibilitiesOf(t).includes(r) && people.some((p) => p.id === t.userId));
      if (found) return { id: found.userId, anyone: false };
    }
  }
  return { id: people.find((p) => p.isOwner)?.id ?? null, anyone: true };
}
