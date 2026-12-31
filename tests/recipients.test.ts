import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { can, type CurrentUser } from "@/core/permissions/can";
import { roles } from "@/core/permissions/schema";
import { peopleWho } from "@/core/recipients/people";
import { resolveRecipients, type RecipientContext, type Target } from "@/core/recipients/resolve";
import { setModuleEnabled } from "@/core/settings/service";
import { siteAccess } from "@/core/sites/schema";
import { setSiteArchived } from "@/core/sites/service";
import { deleteTeam, listTeams, saveTeam, teamOptions, testTeamGroup, type TeamView } from "@/core/teams/service";
import { users, workspaceMembers } from "@/core/users/schema";
import { saveClient } from "@/core/clients/service";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

let ws: Awaited<ReturnType<typeof setupWorkspace>>;
let owner: CurrentUser, admin: CurrentUser, dev: CurrentUser, designer: CurrentUser, client: CurrentUser;
let site: { id: string }, other: { id: string };

const team = (name: string, members: CurrentUser[], extra: Partial<Pick<TeamView, "siteScope" | "siteIds" | "telegramChatId">> = {}) =>
  saveTeam(owner, null, { name, icon: "users", color: "uptime", members: members.map((m) => m.id), siteScope: "all", ...extra });
const resolve = (targets: Target[], extra: Partial<RecipientContext> = {}) => resolveRecipients(db, targets, { workspaceId: ws.workspace.id, siteId: site.id, permission: "monitoring.read", ...extra });
const ids = async (targets: Target[], extra?: Partial<RecipientContext>) => (await resolve(targets, extra)).people.map((p) => p.id).sort();
const same = (...people: CurrentUser[]) => people.map((p) => p.id).sort();
const roleTarget = async (key: Parameters<typeof ws.role>[0]): Promise<Target> => ({ type: "role", id: (await ws.role(key)).id });

/** The designer sees only `site`, and the client only what belongs to its company: `other`. */
beforeAll(async () => {
  ws = await setupWorkspace();
  owner = ws.owner.ctx;
  await db.update(roles).set({ siteScope: "assigned" }).where(eq(roles.id, (await ws.role("designer")).id));
  const company = await saveClient(owner, null, { name: unique("Company") } as never);
  [site, other] = [await addSite(owner, `${unique("one")}.com`), await addSite(owner, `${unique("two")}.com`, { clientId: company.id })];
  admin = (await ws.add("admin")).ctx;
  dev = (await ws.add("developer")).ctx;
  designer = (await ws.add("designer")).ctx;
  client = (await ws.add("client", { clientId: company.id })).ctx;
  await db.insert(siteAccess).values([
    { workspaceId: ws.workspace.id, siteId: site.id, userId: designer.id, responsibility: "design" },
    { workspaceId: ws.workspace.id, siteId: site.id, userId: dev.id, responsibility: "technical" },
    { workspaceId: ws.workspace.id, siteId: site.id, userId: admin.id, responsibility: null },
  ]);
  [designer, client] = [await reload(designer), await reload(client)];
});

describe("each kind of target", () => {
  it("roles, people and everyone", async () => {
    expect(await ids([await roleTarget("developer")])).toEqual(same(dev));
    expect(await ids([{ type: "user", id: admin.id }])).toEqual(same(admin));
    expect(await ids([{ type: "everyone" }])).toEqual(same(owner, admin, dev, designer));
    expect(await ids([])).toEqual([]);
  });

  it("the people responsible for the site", async () => {
    expect(await ids([{ type: "site_responsible" }])).toEqual(same(designer, dev));
    expect(await ids([{ type: "site_responsible", responsibility: "design" }])).toEqual(same(designer));
    expect(await ids([{ type: "site_responsible", responsibility: "content" }])).toEqual([]);
    expect(await ids([{ type: "site_responsible" }], { siteId: other.id })).toEqual([]);
    expect(await ids([{ type: "site_responsible" }], { siteId: null })).toEqual([]);
  });

  it("the people of a ticket and the mentioned ones, only when there are any", async () => {
    const all: Target[] = [{ type: "ticket_assignee" }, { type: "ticket_watchers" }, { type: "mentioned_user" }];
    expect(await ids(all)).toEqual([]);
    expect(await ids(all, { assigneeId: dev.id, watcherIds: [admin.id], mentionedIds: [designer.id] })).toEqual(same(dev, admin, designer));
    expect(await ids([{ type: "ticket_assignee" }], { assigneeId: null })).toEqual([]);
  });

  it("teams, and only for their sites", async () => {
    const everywhere = await team(unique("All"), [dev, admin]);
    const limited = await team(unique("Limited"), [dev, admin], { siteScope: "sites", siteIds: [other.id], telegramChatId: "-1001" });
    expect(await ids([{ type: "team", id: everywhere.id }])).toEqual(same(dev, admin));
    expect(await resolve([{ type: "team", id: limited.id }])).toEqual({ people: [], teams: [], emails: [], chats: [] });
    expect(await resolve([{ type: "everyone" }, { type: "team", id: limited.id }], { siteId: other.id })).toMatchObject({ teams: [{ id: limited.id, telegramChatId: "-1001", via: 1 }] });
    // News about no site isn't about their sites either.
    expect(await ids([{ type: "team", id: limited.id }], { siteId: null })).toEqual([]);
    expect(await ids([{ type: "team", id: crypto.randomUUID() }])).toEqual([]);
  });
});

describe("who is left out, and who is counted once", () => {
  it("each person once, with every way that led there", async () => {
    const t = await team(unique("Devs"), [dev, designer]);
    const { people } = await resolve([{ type: "user", id: dev.id }, { type: "team", id: t.id }, await roleTarget("developer"), { type: "everyone" }]);
    expect(people.filter((p) => p.id === dev.id)).toHaveLength(1);
    expect(people.find((p) => p.id === dev.id)!.via).toEqual([0, 1, 2, 3]);
    expect(people.find((p) => p.id === designer.id)!.via).toEqual([1, 3]);
  });

  it("nobody who can't see the site, however they were chosen", async () => {
    const t = await team(unique("Mixed"), [designer, client, dev]);
    const every: Target[] = [{ type: "user", id: designer.id }, { type: "user", id: client.id }, { type: "team", id: t.id }, { type: "everyone" }, { type: "ticket_assignee" }, { type: "mentioned_user" }];
    const extra = { assigneeId: designer.id, mentionedIds: [client.id, designer.id] };
    expect(await ids(every, { ...extra, siteId: site.id })).toEqual(same(owner, admin, dev, designer));
    expect(await ids(every, { ...extra, siteId: other.id })).toEqual(same(owner, admin, dev, client));
    // About the whole workspace: only people who see everything.
    expect(await ids(every, { ...extra, siteId: null })).toEqual(same(owner, admin, dev));
    // A site of another workspace.
    const foreign = await setupWorkspace();
    const theirs = await addSite(foreign.owner.ctx, `${unique("x")}.com`);
    expect(await ids([{ type: "user", id: foreign.owner.ctx.id }, { type: "user", id: designer.id }], { siteId: theirs.id })).toEqual([]);
  });

  it("nobody without the permission, and nobody when the module is off", async () => {
    expect(await ids([{ type: "everyone" }], { permission: "tickets.read", siteId: other.id })).toEqual(same(owner, admin, dev));
    expect(await ids([{ type: "everyone" }], { permission: "core.settings.manage" })).toEqual(same(owner, admin));
    await setModuleEnabled(owner, "tickets", false);
    expect(await ids([{ type: "everyone" }], { permission: "tickets.read" })).toEqual([]);
    await setModuleEnabled(owner, "tickets", true);
  });

  it("agrees with can() for every member, permission and place", async () => {
    const members = await Promise.all([owner, admin, dev, designer, client].map(reload));
    for (const permission of ["monitoring.read", "tickets.read", "core.sites.internal", "core.jobs.read", "teams.manage"]) {
      for (const siteId of [site.id, other.id]) {
        const expected = members.filter((m) => can(m, permission, { siteId })).map((m) => m.id).sort();
        expect((await peopleWho(db, ws.workspace.id, permission, siteId)).map((p) => p.id).sort(), `${permission} on ${siteId}`).toEqual(expected);
      }
    }
  });

  it("nobody who was disabled, in either way", async () => {
    const [a, b] = [(await ws.add("developer")).ctx, (await ws.add("developer")).ctx];
    const t = await team(unique("Gone"), [a, b]);
    expect(await ids([{ type: "team", id: t.id }])).toEqual(same(a, b));
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, a.id));
    await db.update(workspaceMembers).set({ status: "disabled" }).where(eq(workspaceMembers.userId, b.id));
    expect(await ids([{ type: "team", id: t.id }, { type: "user", id: a.id }, { type: "user", id: b.id }])).toEqual([]);
    // They stay in the team, marked.
    expect((await listTeams(owner)).find((x) => x.id === t.id)!.members.map((m) => m.active)).toEqual([false, false]);
  });

  it("people who only had an archived site", async () => {
    const old = await addSite(owner, `${unique("old")}.com`);
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: old.id, userId: designer.id, responsibility: "design" });
    expect(await ids([{ type: "site_responsible" }], { siteId: old.id })).toEqual(same(designer));
    await setSiteArchived(owner, old.id, true);
    expect(await ids([{ type: "site_responsible" }], { siteId: old.id })).toEqual([]);
  });
});

describe("managing teams", () => {
  it("only with the permission, only own people, and written down", async () => {
    await expect(saveTeam(dev, null, { name: "X", icon: "code", color: "speed", members: [], siteScope: "all" })).rejects.toThrow("permission");
    await expect(listTeams(designer)).rejects.toThrow("permission");
    expect((await teamOptions(admin)).people.map((p) => p.id)).toContain(client.id);
    const stranger = (await setupWorkspace()).owner.ctx;
    await expect(team(unique("Strangers"), [stranger])).rejects.toThrow("not a member");
    await expect(team(unique("No site"), [], { siteScope: "sites" })).rejects.toThrow("at least one site");
    const name = unique("Design team");
    const t = await team(name, [designer]);
    await expect(team(name, [])).rejects.toThrow("already a team");
    await expect(saveTeam(stranger, t.id, { name: "Mine", icon: "code", color: "speed", members: [], siteScope: "all" })).rejects.toThrow("not found");
    await saveTeam(owner, t.id, { name: `${name} 2`, icon: "palette", color: "speed", members: [designer.id, admin.id], siteScope: "all" });
    const log = await db.select().from(activityLog).where(and(eq(activityLog.targetId, t.id), eq(activityLog.action, "team.update"))).orderBy(activityLog.createdAt);
    expect(log[0]!.data).toMatchObject({ name: { to: `${name} 2` }, members: { from: [designer.email] } });
    expect((log[0]!.data!.members as { to: string[] }).to).toHaveLength(2);
    await deleteTeam(owner, t.id);
    expect((await listTeams(owner)).some((x) => x.id === t.id)).toBe(false);
  });

  it("a test goes only to the group of the team", async () => {
    const t = await team(unique("Group"), [dev], { telegramChatId: "-100200" });
    await testTeamGroup(owner, t.id);
    const sent = await db.select({ channel: notifications.channel, recipient: notifications.recipient }).from(notifications).innerJoin(events, eq(events.id, notifications.eventId)).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.type, "alert.test")));
    expect(sent).toEqual([{ channel: "telegram", recipient: "-100200" }]);
    await expect(testTeamGroup(owner, (await team(unique("No group"), [])).id)).rejects.toThrow("no Telegram group");
  });
});
