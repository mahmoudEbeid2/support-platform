import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/core/db/client";
import { RESPONSIBILITIES } from "@/core/sites/constants";
import { siteAccess } from "@/core/sites/schema";
import { teamMembers, teams } from "@/core/teams/schema";
import { peopleWho, type Member } from "./people";

/** Who should hear about something. Saved in rules, and the same everywhere. */
export const targetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("team"), id: z.uuid() }),
  z.object({ type: z.literal("role"), id: z.uuid() }),
  z.object({ type: z.literal("user"), id: z.uuid() }),
  z.object({ type: z.literal("everyone") }),
  /** Without a responsibility: everyone who is responsible for something on the site. */
  z.object({ type: z.literal("site_responsible"), responsibility: z.enum(RESPONSIBILITIES).optional() }),
  z.object({ type: z.literal("ticket_assignee") }),
  z.object({ type: z.literal("ticket_watchers") }),
  z.object({ type: z.literal("mentioned_user") }),
]);
export type Target = z.infer<typeof targetSchema>;

export interface RecipientContext {
  workspaceId: string;
  /** The site it is about. Null is about the whole workspace. */
  siteId: string | null;
  /** Needed to see it. People without it on this site never hear about it. */
  permission: string;
  assigneeId?: string | null;
  watcherIds?: readonly string[];
  mentionedIds?: readonly string[];
}

export interface ResolvedPerson extends Member {
  /** The targets that led to this person, by their place in the list. */
  via: number[];
}
export interface ResolvedTeam {
  id: string;
  name: string;
  telegramChatId: string | null;
  via: number;
}

/** Turns targets into people: each person once, only active ones, and only those who may see the site. */
export async function resolveRecipients(ex: Executor, targets: readonly Target[], ctx: RecipientContext): Promise<{ people: ResolvedPerson[]; teams: ResolvedTeam[] }> {
  if (!targets.length) return { people: [], teams: [] };
  const members = await peopleWho(ex, ctx.workspaceId, ctx.permission, ctx.siteId);
  const teamIds = targets.flatMap((t) => (t.type === "team" ? t.id : []));
  const found = teamIds.length
    ? (await ex.select().from(teams).where(and(eq(teams.workspaceId, ctx.workspaceId), inArray(teams.id, teamIds)))).filter((t) => t.siteScope === "all" || (ctx.siteId !== null && t.siteIds.includes(ctx.siteId)))
    : [];
  const inTeams = found.length ? await ex.select({ teamId: teamMembers.teamId, userId: teamMembers.userId }).from(teamMembers).where(inArray(teamMembers.teamId, found.map((t) => t.id))) : [];
  const responsible = ctx.siteId && targets.some((t) => t.type === "site_responsible")
    ? await ex.select({ userId: siteAccess.userId, responsibility: siteAccess.responsibility }).from(siteAccess).where(and(eq(siteAccess.siteId, ctx.siteId), eq(siteAccess.workspaceId, ctx.workspaceId)))
    : [];

  const fits = (t: Target, m: Member): boolean => {
    switch (t.type) {
      case "everyone": return true;
      case "user": return m.id === t.id;
      case "role": return m.roleId === t.id;
      case "team": return inTeams.some((x) => x.teamId === t.id && x.userId === m.id);
      case "site_responsible": return responsible.some((r) => r.userId === m.id && (t.responsibility ? r.responsibility === t.responsibility : r.responsibility !== null));
      case "ticket_assignee": return ctx.assigneeId === m.id;
      case "ticket_watchers": return ctx.watcherIds?.includes(m.id) ?? false;
      case "mentioned_user": return ctx.mentionedIds?.includes(m.id) ?? false;
    }
  };
  return {
    people: members.flatMap((m) => {
      const via = targets.flatMap((t, i) => (fits(t, m) ? i : []));
      return via.length ? [{ ...m, via }] : [];
    }),
    teams: targets.flatMap((t, via) => (t.type === "team" ? found.filter((f) => f.id === t.id).map(({ id, name, telegramChatId }) => ({ id, name, telegramChatId, via })) : [])),
  };
}
