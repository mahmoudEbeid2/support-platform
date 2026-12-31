import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/core/db/client";
import { notifications } from "@/core/events/schema";
import { getInbox } from "@/core/inbox/service";
import { syncRules } from "@/core/notifications/rules/defaults";
import { listRules, resetRule, saveRule, switchRule } from "@/core/notifications/rules/service";
import { notificationRules } from "@/core/notifications/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { updateWorkspaceSettings } from "@/core/settings/service";
import type { Responsibility } from "@/core/sites/constants";
import { createSite, setSitePeople } from "@/core/sites/service";
import { users } from "@/core/users/schema";
import { listMessages, listChannels, unreadByChannel } from "@/modules/chat/service";
import { createTicket, getTicket, replyToTicket, updateTicket } from "@/modules/tickets/service";
import { reload, setupWorkspace, siteData, unique } from "./helpers";

async function world() {
  const ws = await setupWorkspace();
  const named = async (key: "developer" | "designer", name: string) => {
    const { ctx } = await ws.add(key);
    await db.update(users).set({ name }).where(eq(users.id, ctx.id));
    return reload(ctx);
  };
  const owner = await reload(ws.owner.ctx);
  const [amr, basma] = [await named("developer", "Amr"), await named("developer", "Basma")];
  const domain = `${unique("addvet")}.com`;
  const site = await createSite(owner, { ...siteData(domain), name: "Addvet" });
  const people = (list: [CurrentUser, Responsibility[]][]) => setSitePeople(owner, site.id, list.map(([u, responsibilities]) => ({ userId: u.id, responsibilities })));
  const sent = async () => (await db.select().from(notifications).where(eq(notifications.workspaceId, ws.workspace.id))).filter((n) => n.channel !== "push");
  const to = async () => (await sent()).map((n) => `${n.channel} ${n.recipient}`).sort();
  const heard = async (u: CurrentUser) => (await getInbox(u)).items.map((i) => i.title);
  const group = () => updateWorkspaceSettings(owner, { name: "Test", timezone: "UTC", settings: { telegramChatId: "-100" } });
  return { ws, owner, amr, basma, site, people, sent, to, heard, group, id: ws.workspace.id };
}
let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => { w = await world(); });
afterEach(() => void vi.unstubAllEnvs());
const ticket = (siteId: string | null, extra = {}) => ({ siteId, type: "technical" as const, title: "FIX", ...extra });
const soon = (n: { nextAttemptAt: Date }) => n.nextAttemptAt.getTime() < Date.now() + 2000;

describe("a new ticket", () => {
  it("reaches whoever is responsible for the site, in the app and by email, at once", async () => {
    await w.people([[w.basma, ["design"]]]);
    await createTicket(w.amr, ticket(w.site.id));
    expect(await w.heard(w.basma)).toEqual(["Amr opened #1 FIX"]);
    expect(await w.to()).toContain(`email ${w.basma.email}`);
    expect(await w.heard(w.amr)).toEqual([]);
    expect(await w.to()).not.toContain(`email ${w.amr.email}`);
    const sent = await w.sent();
    expect(sent.every(soon)).toBe(true);
    expect(sent.find((n) => n.recipient === w.basma.email)!.reason).toBe("Tickets: New ticket (technical or content)");
  });

  it("that nobody is responsible for reaches the role that does this work, and the Owners while nobody is an Admin", async () => {
    const second = await w.ws.add("owner");
    await createTicket(w.amr, ticket(null));
    expect(await w.to()).toEqual([`email ${w.basma.email}`, `email ${w.owner.email}`, `email ${second.user.email}`].sort());
    expect(await w.heard(await reload(second.ctx))).toEqual(["Amr opened #1 FIX"]);
    await updateWorkspaceSettings(w.owner, { name: "Test", timezone: "UTC", settings: { alertEmails: ["ops@example.com"] } });
    await createTicket(w.amr, ticket(null));
    expect(await w.to()).not.toContain("email ops@example.com");
    // The only Designer opens a design ticket: nobody else would know.
    const { ctx } = await w.ws.add("designer");
    await createTicket(ctx, ticket(null, { type: "design", assigneeId: ctx.id }));
    expect(await w.to()).toContain("email ops@example.com");
  });

  it("of the only responsible person reaches the others of the role: they know already", async () => {
    await w.people([[w.amr, ["technical"]]]);
    await createTicket(w.amr, ticket(w.site.id));
    expect(await w.to()).toEqual([`email ${w.basma.email}`, `email ${w.owner.email}`].sort());
  });

  it("that is urgent also goes to Telegram and the Owners", async () => {
    await w.ws.add("admin").then(({ user }) => db.update(users).set({ email: `admin-${w.id}@example.com` }).where(eq(users.id, user.id)));
    const admin = `email admin-${w.id}@example.com`;
    await w.group();
    await w.people([[w.basma, ["technical"]]]);
    await createTicket(w.amr, ticket(w.site.id));
    expect(await w.to()).toEqual([admin, `email ${w.basma.email}`].sort());
    await createTicket(w.amr, ticket(w.site.id, { priority: "urgent" }));
    expect(await w.to()).toEqual([admin, admin, `email ${w.basma.email}`, `email ${w.basma.email}`, `email ${w.owner.email}`, "telegram -100"].sort());
    // One that becomes urgent later is told the same way, once.
    const t = await createTicket(w.owner, ticket(w.site.id));
    const before = (await w.to()).filter((x) => x === "telegram -100").length;
    await updateTicket(w.owner, t.number, { priority: "urgent" });
    await updateTicket(w.owner, t.number, { priority: "urgent" });
    expect((await w.to()).filter((x) => x === "telegram -100")).toHaveLength(before + 1);
    expect(await w.heard(w.basma)).toContain(`${w.owner.name || w.owner.email} made it urgent: #3 FIX`);
  });
});

it("whoever asked for it gets an email when it is answered and when it is done, grouped", async () => {
  await w.people([[w.basma, ["technical"]]]);
  const t = await createTicket(w.amr, ticket(w.site.id));
  await db.delete(notifications).where(eq(notifications.workspaceId, w.id));
  await replyToTicket(w.basma, t.number, { body: "On it" });
  await updateTicket(w.basma, t.number, { status: "done" });
  const mine = (await w.sent()).filter((n) => n.recipient === w.amr.email);
  expect(mine).toHaveLength(1);
  expect(soon(mine[0]!)).toBe(false);
  // Nobody hears about what they did themselves.
  expect((await w.sent()).some((n) => n.recipient === w.basma.email)).toBe(false);
  await db.delete(notifications).where(eq(notifications.workspaceId, w.id));
  await updateTicket(w.amr, t.number, { status: "in_progress" });
  await updateTicket(w.amr, t.number, { status: "done" });
  expect((await w.sent()).some((n) => n.recipient === w.amr.email)).toBe(false);
});

describe("the default rules", () => {
  const rule = async (key: string) => (await db.select().from(notificationRules).where(and(eq(notificationRules.workspaceId, w.id), eq(notificationRules.key, key))))[0]!;
  it("come to a workspace that is there already, and only change where nobody did", async () => {
    // As an older release left it.
    await db.delete(notificationRules).where(and(eq(notificationRules.workspaceId, w.id), eq(notificationRules.key, "tickets.created")));
    for (const key of ["renewals", "uptime"]) await db.update(notificationRules).set({ kinds: [], targets: [{ type: "alert_list" }] }).where(eq(notificationRules.id, (await rule(key)).id));
    await switchRule(w.owner, (await rule("uptime")).id, { channel: "telegram", on: false });
    await syncRules(db, w.id);
    expect((await rule("tickets.created")).enabled).toBe(true);
    expect((await rule("renewals")).targets).toEqual([{ type: "everyone" }, { type: "alert_list" }]);
    expect(await rule("uptime")).toMatchObject({ targets: [{ type: "alert_list" }], channels: ["in_app", "email"] });
    const changed = async () => (await listRules(w.owner)).rules.filter((r) => r.changed).map((r) => r.category);
    expect(await changed()).toEqual(["uptime"]);

    await resetRule(w.owner, (await rule("uptime")).id);
    expect(await changed()).toEqual([]);
    expect((await rule("uptime")).channels).toEqual(["in_app", "email", "telegram"]);
    // From here on it follows the defaults again.
    await db.update(notificationRules).set({ targets: [{ type: "alert_list" }] }).where(eq(notificationRules.id, (await rule("uptime")).id));
    await syncRules(db, w.id);
    expect((await rule("uptime")).targets).toHaveLength(4);
    // A rule of their own has no default.
    await saveRule(w.owner, null, { category: "uptime", name: "Mine", targets: [{ type: "owners" }], channels: ["email"], maxDays: "", escalateMinutes: "" });
    const own = (await listRules(w.owner)).rules.find((r) => r.name === "Mine")!;
    await expect(resetRule(w.owner, own.id)).rejects.toThrow("no default");
    await expect(resetRule(w.amr, own.id)).rejects.toThrow();
  });
});

describe("in the chat", () => {
  const last = async (u: CurrentUser, siteId: string | null) => (await listMessages(u, siteId)).messages.at(-1);
  it("each ticket has a card that follows it, and a line when it is done", async () => {
    await w.people([[w.basma, ["technical"]]]);
    const t = await createTicket(w.amr, ticket(w.site.id));
    const card = (await last(w.basma, w.site.id))!;
    expect(card).toMatchObject({ kind: "note", data: { type: "ticket", number: t.number, title: "FIX", status: "new", ticketType: "technical", priority: "normal", assignee: "Basma", by: "Amr" } });
    // Something to see, but not something to read.
    expect(await unreadByChannel(w.basma)).toEqual({});
    await updateTicket(w.basma, t.number, { priority: "urgent" });
    const [same] = (await listMessages(w.basma, w.site.id)).messages;
    expect(same).toMatchObject({ id: card.id, data: { priority: "urgent" } });
    expect(same!.rev).toBeGreaterThan(card.rev);
    await updateTicket(w.basma, t.number, { status: "done" });
    const all = (await listMessages(w.basma, w.site.id)).messages;
    expect(all.map((m) => m.data?.type)).toEqual(["ticket", "ticket_done"]);
    expect(all.map((m) => m.data)).toMatchObject([{ status: "done" }, { number: t.number, by: "Basma" }]);
    expect((await listChannels(w.basma)).sites[0]!.last!.text).toBe("#1 marked done by Basma");
    expect((await getTicket(w.basma, t.number)).links).toMatchObject([{ kind: "chat", title: "#Addvet", href: `/chat/${w.site.id}?m=${card.seq}` }]);
  });

  it("a general ticket goes to General, and its title only to people who see tickets", async () => {
    await createTicket(w.owner, ticket(null));
    expect(await last(w.amr, null)).toMatchObject({ data: { type: "ticket", title: "FIX" } });
    const blind = { ...w.amr, permissions: new Set([...w.amr.permissions].filter((p) => p !== "tickets.read")) };
    expect(JSON.stringify(await last(blind, null))).not.toContain("FIX");
  });
});
