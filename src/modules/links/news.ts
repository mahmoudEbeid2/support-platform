import { eq } from "drizzle-orm";
import type { Tx } from "@/core/db/client";
import { emitEvent } from "@/core/events/service";
import { addToInbox } from "@/core/inbox/service";
import { peopleWho } from "@/core/recipients/people";
import { sites } from "@/core/sites/schema";
import { teamMembers } from "@/core/teams/schema";
import { linkPath } from "./constants";
import { linkAccess, type links } from "./schema";

export type Link = typeof links.$inferSelect;
export type LinkNews = "new_version" | "review_requested" | "review_done" | "archived" | "stopped_opening" | "opens_again" | "staging_down" | "staging_up";

/** The people who may see a private link. */
export async function peopleOf(tx: Tx, link: Link) {
  const people = await peopleWho(tx, link.workspaceId, "links.read", link.siteId);
  const given = await tx.select({ userId: linkAccess.userId, member: teamMembers.userId }).from(linkAccess).leftJoin(teamMembers, eq(teamMembers.teamId, linkAccess.teamId)).where(eq(linkAccess.linkId, link.id));
  return people.filter((p) => p.isOwner || given.some((g) => (g.userId ?? g.member) === p.id));
}

/** Tells whoever the rules name. News about a private link stays with the people of that link, and inside the app. */
export async function tell(tx: Tx, link: Link, type: LinkNews, o: { actorId: string | null; payload?: Record<string, unknown>; title: string }) {
  const payload = { linkId: link.id, siteId: link.siteId, name: link.name, linkType: link.type, ...o.payload };
  if (!link.private) {
    return void (await emitEvent(tx, { workspaceId: link.workspaceId, module: "links", type: `links.${type}`, siteId: link.siteId ?? undefined, dedupeKey: `links.${type}:${crypto.randomUUID()}`, payload, except: o.actorId ?? undefined }));
  }
  const people = (await peopleOf(tx, link)).filter((p) => p.id !== o.actorId);
  await addToInbox(tx, people.map((p) => ({
    workspaceId: link.workspaceId, userId: p.id, permission: "links.read", siteId: link.siteId, kind: `links.${type}`, category: "design" as const, severity: type === "stopped_opening" || type === "staging_down" ? "warning" as const : "info" as const,
    title: o.title, body: "Private link", href: linkPath(link.siteId, link.id), subjectId: link.id,
  })));
}

export const siteOf = async (tx: Tx, siteId: string | null) => (siteId ? ((await tx.select({ id: sites.id, name: sites.name, domain: sites.domain }).from(sites).where(eq(sites.id, siteId)))[0] ?? null) : null);
