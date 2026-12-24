import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { isUniqueViolation } from "@/core/db/errors";
import { UserError } from "@/core/errors";
import { emitEvent } from "@/core/events/service";
import { telegramChat } from "@/core/manifest";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { roles } from "@/core/permissions/schema";
import { sites } from "@/core/sites/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { uuid } from "@/core/validation";
import { TEAM_COLORS, TEAM_ICONS } from "./constants";
import { teamMembers, teams } from "./schema";

export const teamInput = z
  .object({
    name: z.string().trim().min(1, "Enter a name").max(60),
    description: z.string().trim().max(200).default(""),
    icon: z.enum(TEAM_ICONS),
    color: z.enum(TEAM_COLORS),
    members: z.array(uuid).max(200),
    siteScope: z.enum(["all", "sites"]),
    siteIds: z.array(uuid).max(2000).default([]),
    telegramChatId: telegramChat,
  })
  .refine((t) => t.siteScope === "all" || t.siteIds.length > 0, "Choose at least one site, or all sites.");

export async function listTeams(user: CurrentUser) {
  authorize(user, "teams.manage");
  const [all, members] = await Promise.all([
    db.select().from(teams).where(eq(teams.workspaceId, user.workspace.id)).orderBy(asc(teams.name)),
    db
      .select({ teamId: teamMembers.teamId, id: users.id, name: users.name, email: users.email, status: workspaceMembers.status, disabledAt: users.disabledAt })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .innerJoin(workspaceMembers, and(eq(workspaceMembers.userId, users.id), eq(workspaceMembers.workspaceId, teamMembers.workspaceId)))
      .where(eq(teamMembers.workspaceId, user.workspace.id))
      .orderBy(asc(users.email)),
  ]);
  return all.map((t) => ({
    id: t.id, name: t.name, description: t.description, icon: t.icon, color: t.color, siteScope: t.siteScope, siteIds: t.siteIds, telegramChatId: t.telegramChatId ?? "",
    members: members.filter((m) => m.teamId === t.id).map((m) => ({ id: m.id, name: m.name || m.email, active: m.status === "active" && !m.disabledAt })),
  }));
}
export type TeamView = Awaited<ReturnType<typeof listTeams>>[number];

/** For the dialog: who can be in a team, and the sites it can be limited to. */
export async function teamOptions(user: CurrentUser) {
  authorize(user, "teams.manage");
  const [people, siteList] = await Promise.all([
    db
      .select({ id: users.id, name: users.name, email: users.email, role: roles.name })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
      .where(and(eq(workspaceMembers.workspaceId, user.workspace.id), eq(workspaceMembers.status, "active"), isNull(users.disabledAt)))
      .orderBy(asc(users.name), asc(users.email)),
    db.select({ id: sites.id, name: sites.name, domain: sites.domain }).from(sites).where(and(eq(sites.workspaceId, user.workspace.id), isNull(sites.archivedAt))).orderBy(asc(sites.name)),
  ]);
  return { people: people.map((p) => ({ id: p.id, name: p.name || p.email, email: p.email, role: p.role })), sites: siteList };
}
export type TeamOptions = Awaited<ReturnType<typeof teamOptions>>;

async function findTeam(tx: Tx, user: CurrentUser, id: string) {
  const [team] = await tx.select().from(teams).where(and(eq(teams.id, id), eq(teams.workspaceId, user.workspace.id))).for("update");
  if (!team) throw new UserError("Team not found.");
  const members = await tx.select({ email: users.email }).from(teamMembers).innerJoin(users, eq(users.id, teamMembers.userId)).where(eq(teamMembers.teamId, id)).orderBy(asc(users.email));
  return { ...team, members: members.map((m) => m.email) };
}

/** Adds a team, or changes it when `id` is given. */
export async function saveTeam(user: CurrentUser, id: string | null, input: z.input<typeof teamInput>) {
  authorize(user, "teams.manage");
  const { members, siteIds, telegramChatId, ...data } = teamInput.parse(input);
  const workspaceId = user.workspace.id;
  try {
    return await db.transaction(async (tx) => {
      const before = id ? await findTeam(tx, user, id) : null;
      const ids = [...new Set(members)];
      const people = ids.length ? await tx.select({ id: users.id, email: users.email }).from(workspaceMembers).innerJoin(users, eq(users.id, workspaceMembers.userId)).where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(users.id, ids))).orderBy(asc(users.email)) : [];
      if (people.length !== ids.length) throw new UserError("One of these people is not a member any more.");
      const own = data.siteScope === "sites" ? await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.workspaceId, workspaceId), inArray(sites.id, siteIds))) : [];
      if (data.siteScope === "sites" && !own.length) throw new UserError("Site not found.");
      const values = { ...data, siteIds: own.map((s) => s.id), telegramChatId: telegramChatId || null };
      const [team] = before ? await tx.update(teams).set(values).where(eq(teams.id, before.id)).returning() : await tx.insert(teams).values({ ...values, workspaceId }).returning();
      if (before) await tx.delete(teamMembers).where(eq(teamMembers.teamId, before.id));
      if (ids.length) await tx.insert(teamMembers).values(ids.map((userId) => ({ workspaceId, teamId: team!.id, userId })));
      const emails = people.map((p) => p.email);
      await logUserAction(tx, user, {
        action: before ? "team.update" : "team.create",
        target: { type: "team", id: team!.id, name: team!.name },
        data: before ? diff({ ...before, sites: before.siteIds.length }, { ...data, telegramChatId: values.telegramChatId, sites: own.length, members: emails }) : { members: emails },
      });
      return team!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`There is already a team named "${data.name}".`);
    throw err;
  }
}

export async function deleteTeam(user: CurrentUser, id: string) {
  authorize(user, "teams.manage");
  await db.transaction(async (tx) => {
    const team = await findTeam(tx, user, id);
    await tx.delete(teams).where(eq(teams.id, id));
    await logUserAction(tx, user, { action: "team.delete", target: { type: "team", id, name: team.name }, data: { members: team.members } });
  });
}

/** A test message to the group of the team only. */
export async function testTeamGroup(user: CurrentUser, id: string) {
  authorize(user, "teams.manage");
  await db.transaction(async (tx) => {
    const team = await findTeam(tx, user, id);
    if (!team.telegramChatId) throw new UserError("This team has no Telegram group.");
    await emitEvent(tx, { workspaceId: user.workspace.id, module: "core", type: "alert.test", dedupeKey: `alert.test:${crypto.randomUUID()}`, payload: { by: user.email, team: team.name }, to: [{ channel: "telegram", recipient: team.telegramChatId }] });
  });
}
