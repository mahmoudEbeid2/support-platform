import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { getCoreSettings } from "@/core/settings/service";
import { roles } from "@/core/permissions/schema";
import { responsibilitiesOf, type Responsibility } from "@/core/sites/constants";
import { siteAccess } from "@/core/sites/schema";
import { teamMembers, teams } from "@/core/teams/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { peopleWho, type Member } from "./people";
import { rolesOf, standInFor } from "./stand-in";
import type { Target } from "./targets";

export { targetSchema, type Target } from "./targets";

export interface RecipientContext {
  workspaceId: string;
  /** The site it is about. Null is about the whole workspace. */
  siteId: string | null;
  /** Other sites it is about too. Their responsible people hear about it, and nobody else because of them. */
  alsoSiteIds?: readonly string[];
  /** Needed to see it. People without it on this site never hear about it. */
  permission: string;
  assigneeId?: string | null;
  requesterId?: string | null;
  /** Who has to act on the ticket now. */
  turnId?: string | null;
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

export interface Resolved {
  people: ResolvedPerson[];
  teams: ResolvedTeam[];
  /** The alert list: addresses, which can be of someone without an account, and the Telegram group. */
  emails: string[];
  chats: string[];
}

/** Turns targets into people: each person once, only active ones, and only those who may see the site. */
export async function resolveRecipients(ex: Executor, targets: readonly Target[], ctx: RecipientContext): Promise<Resolved> {
  if (!targets.length) return { people: [], teams: [], emails: [], chats: [] };
  const has = (type: Target["type"]) => targets.some((t) => t.type === type);
  const settings = has("alert_list") || has("alert_group") ? await alertList(ex, ctx.workspaceId) : { emails: [], chats: [] };
  const list = has("alert_list") ? settings : { ...settings, emails: [] };
  // While nobody has a role, someone else hears about it in their place.
  const roleOf = has("role") ? await rolesOf(ex, ctx.workspaceId) : [];
  const members = await peopleWho(ex, ctx.workspaceId, ctx.permission, ctx.siteId);
  const teamIds = targets.flatMap((t) => (t.type === "team" ? t.id : []));
  const found = teamIds.length
    ? (await ex.select().from(teams).where(and(eq(teams.workspaceId, ctx.workspaceId), inArray(teams.id, teamIds)))).filter((t) => t.siteScope === "all" || (ctx.siteId !== null && t.siteIds.includes(ctx.siteId)))
    : [];
  const inTeams = found.length ? await ex.select({ teamId: teamMembers.teamId, userId: teamMembers.userId }).from(teamMembers).where(inArray(teamMembers.teamId, found.map((t) => t.id))) : [];
  const responsible = ctx.siteId && targets.some((t) => t.type === "site_responsible")
    ? await ex.select({ userId: siteAccess.userId, responsibility: siteAccess.responsibility, responsibilities: siteAccess.responsibilities }).from(siteAccess).where(and(eq(siteAccess.siteId, ctx.siteId), eq(siteAccess.workspaceId, ctx.workspaceId)))
    : [];

  // By person: what they look after on the other sites.
  const elsewhere = new Map<string, { member: Member; responsibilities: Responsibility[] }>();
  if (ctx.alsoSiteIds?.length && has("site_responsible")) {
    const rows = await ex.select({ siteId: siteAccess.siteId, userId: siteAccess.userId, responsibility: siteAccess.responsibility, responsibilities: siteAccess.responsibilities }).from(siteAccess).where(and(inArray(siteAccess.siteId, [...ctx.alsoSiteIds]), eq(siteAccess.workspaceId, ctx.workspaceId)));
    for (const siteId of new Set(rows.filter((r) => responsibilitiesOf(r).length).map((r) => r.siteId))) {
      const may = await peopleWho(ex, ctx.workspaceId, ctx.permission, siteId);
      for (const r of rows.filter((x) => x.siteId === siteId)) {
        const member = may.find((m) => m.id === r.userId);
        if (member) elsewhere.set(r.userId, { member, responsibilities: [...(elsewhere.get(r.userId)?.responsibilities ?? []), ...responsibilitiesOf(r)] });
      }
    }
  }
  const caresFor = (id: string, responsibility?: Responsibility) => {
    const found = elsewhere.get(id)?.responsibilities ?? [];
    return responsibility ? found.includes(responsibility) : found.length > 0;
  };
  const everyone = [...members, ...[...elsewhere.values()].map((e) => e.member).filter((m) => !members.some((x) => x.id === m.id))];

  const fits = (t: Target, m: Member): boolean => {
    // Someone who is only here for another site.
    if (t.type !== "site_responsible" && !members.some((x) => x.id === m.id)) return false;
    switch (t.type) {
      case "everyone": return true;
      case "owners": return m.isOwner;
      case "alert_list": return list.emails.includes(m.email.toLowerCase());
      case "user": return m.id === t.id;
      case "role": return m.roleId === (standInFor(roleOf, t.id)?.id ?? t.id);
      case "team": return inTeams.some((x) => x.teamId === t.id && x.userId === m.id);
      case "site_responsible": return caresFor(m.id, t.responsibility) || responsible.some((r) => r.userId === m.id && (t.responsibility ? responsibilitiesOf(r).includes(t.responsibility) : responsibilitiesOf(r).length > 0));
      // Whoever sends it looks if someone was found, see `deliverTo`.
      case "alert_fallback":
      case "alert_group": return false;
      case "ticket_requester": return ctx.requesterId === m.id;
      case "ticket_assignee": return ctx.assigneeId === m.id;
      case "ticket_turn": return ctx.turnId === m.id;
      case "ticket_watchers": return ctx.watcherIds?.includes(m.id) ?? false;
      case "mentioned_user": return ctx.mentionedIds?.includes(m.id) ?? false;
    }
  };
  return {
    ...list,
    people: everyone.flatMap((m) => {
      const via = targets.flatMap((t, i) => (fits(t, m) ? i : []));
      return via.length ? [{ ...m, via }] : [];
    }),
    teams: targets.flatMap((t, via) => (t.type === "team" ? found.filter((f) => f.id === t.id).map(({ id, name, telegramChatId }) => ({ id, name, telegramChatId, via })) : [])),
  };
}

/** Who got every alert before there were rules. */
export async function alertList(ex: Executor, workspaceId: string) {
  const { alertEmails, telegramChatId } = await getCoreSettings(ex, workspaceId);
  const emails = alertEmails.length
    ? alertEmails
    : (
        await ex
          .select({ email: users.email })
          .from(workspaceMembers)
          .innerJoin(users, eq(users.id, workspaceMembers.userId))
          .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
          .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.status, "active"), eq(roles.isOwner, true), isNull(users.disabledAt)))
      ).map((o) => o.email);
  return { emails: [...new Set(emails.map((e) => e.toLowerCase()))], chats: telegramChatId ? [telegramChatId] : [] };
}
