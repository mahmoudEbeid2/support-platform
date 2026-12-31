import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/core/db/client";
import { ackEvent } from "@/core/events/inbox";
import { events, notifications } from "@/core/events/schema";
import { emitEvent } from "@/core/events/service";
import { inboxItems } from "@/core/inbox/schema";
import { getInbox } from "@/core/inbox/service";
import type { RenderedEvent } from "@/core/modules/types";
import { quietUntil } from "@/core/notifications/quiet";
import { ruleMatches } from "@/core/notifications/rules/route";
import { categoriesOfTeams, deleteRule, listMutes, listRules, previewRecipients, saveOverride, saveQuietHours, saveRule, setMute, switchRule } from "@/core/notifications/rules/service";
import { notificationRules } from "@/core/notifications/schema";
import { dispatchNotifications, escalateDue, type Senders } from "@/core/notifications/service";
import type { Target } from "@/core/recipients/targets";
import { updateWorkspaceSettings } from "@/core/settings/service";
import { saveTeam } from "@/core/teams/service";
import { users } from "@/core/users/schema";
import { kindDefs, modules } from "@/registry";
import { createTicket } from "@/modules/tickets/service";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const silent: Senders = { email: async () => {}, telegram: async () => {}, push: async () => {} };
beforeEach(async () => {
  while (await dispatchNotifications(silent));
});

async function setup() {
  const ws = await setupWorkspace();
  const site = await addSite(ws.owner.ctx, `${unique("s")}.example.com`);
  const owner = await reload(ws.owner.ctx);
  const workspaceId = ws.workspace.id;
  const down = (extra = {}) => emitEvent(db, { workspaceId, siteId: site.id, module: "monitoring", type: "monitoring.site_down", dedupeKey: unique("d"), payload: { check: "http", cause: "HTTP 503", attempts: 1, since: new Date().toISOString() }, ...extra });
  const slow = () => emitEvent(db, { workspaceId, siteId: site.id, module: "monitoring", type: "monitoring.check_failing", dedupeKey: unique("s"), payload: { check: "slow", cause: "9 s", since: new Date().toISOString() } });
  const outbox = async () => (await db.select({ c: notifications.channel, r: notifications.recipient }).from(notifications).where(eq(notifications.workspaceId, workspaceId)).orderBy(asc(notifications.channel), asc(notifications.recipient))).map((n) => `${n.c} ${n.r}`);
  const inbox = async () => (await db.select({ email: users.email, title: inboxItems.title }).from(inboxItems).innerJoin(users, eq(users.id, inboxItems.userId)).where(eq(inboxItems.workspaceId, workspaceId)));
  const rule = async (category: string) => (await listRules(owner)).rules.find((r) => r.category === category)!;
  /** Changes the default rule of a category. What the Owners always hear is off, so only this rule speaks. */
  const change = async (category: string, values: object) => {
    const owners = (await listRules(owner)).rules.find((r) => r.category === category && r.name === "Critical, for the Owners");
    if (owners?.channels.length) await switchRule(owner, owners.id, { enabled: false });
    const { id, ...old } = await rule(category);
    await saveRule(owner, id, { ...old, ...values });
  };
  const chat = (id: string, chatId: string) => db.update(users).set({ telegramChatId: chatId }).where(eq(users.id, id));
  const team = (name: string, members: string[], extra = {}) => saveTeam(owner, null, { name, icon: "users", color: "speed", members, siteScope: "all", ...extra });
  return { ws, site, owner, workspaceId, down, slow, outbox, inbox, rule, change, chat, team };
}
const settings = (s: Awaited<ReturnType<typeof setup>>, values: object) => updateWorkspaceSettings(s.owner, { name: "Test", timezone: "UTC", settings: values });

it("every event that reaches people is in the catalog, under its own module", () => {
  for (const m of modules) {
    for (const [type, def] of Object.entries(m.events)) {
      if (typeof def.kind === "string") expect(kindDefs.has(def.kind), type).toBe(true);
    }
    for (const key of Object.keys(m.kinds ?? {})) expect(key.startsWith(`${m.key}.`), key).toBe(true);
  }
  const kindOf = (type: string, payload: object) => {
    const kind = modules.find((m) => m.key === "monitoring")!.events[type]!.kind!;
    return typeof kind === "function" ? kind(payload as never) : kind;
  };
  for (const check of ["redirect", "must_contain", "slow", "page_size", "domain_status", "domain_lock", "domain_ns", "dns_a", "dns_mx", "ssl", "sitemap_broken", "sitemap_pages", "woo", "woo_api", "noindex", "contact"]) {
    expect(kindDefs.has(kindOf("monitoring.check_failing", { check })), check).toBe(true);
    expect(kindOf("monitoring.check_failing", { check }), check).not.toBe("monitoring.down");
    expect(kindOf("monitoring.check_recovered", { check })).toBe(kindOf("monitoring.check_failing", { check }));
  }
  expect(kindOf("monitoring.reminder", { status: "up", incidents: [{ check: "slow", severity: "warning" }, { check: "noindex", severity: "critical" }] })).toBe("monitoring.noindex");
  expect(kindOf("monitoring.expiry_urgent", { daysLeft: 3 })).toBe("monitoring.expiring");
  expect(kindOf("monitoring.expiry_urgent", { daysLeft: -1 })).toBe("monitoring.expired");
});

describe("without anyone touching the rules", () => {
  it("critical alerts go to the Admins, every Owner and the group", async () => {
    const s = await setup();
    const second = await s.ws.add("owner");
    const admin = await s.ws.add("admin");
    await settings(s, { telegramChatId: "-1001" });
    await s.down();
    expect(await s.outbox()).toEqual([`email ${s.owner.email}`, `email ${second.user.email}`, `email ${admin.user.email}`, "telegram -1001"].sort());
    expect((await s.inbox()).map((i) => i.email).sort()).toEqual([s.owner.email, second.user.email, admin.user.email].sort());
  });

  it("the alert emails get what is critical, besides the people of the rules", async () => {
    const s = await setup();
    const { user } = await s.ws.add("admin");
    await settings(s, { alertEmails: ["ops@example.com", user.email], telegramChatId: "" });
    await s.slow();
    expect(await s.outbox()).toEqual([`email ${user.email}`]);
    expect((await s.inbox()).map((i) => i.email)).toEqual([user.email]);
    await s.down();
    expect((await s.outbox()).slice().sort()).toEqual([`email ops@example.com`, `email ${s.owner.email}`, `email ${user.email}`, `email ${user.email}`].sort());
  });

  it("the default rules are only added once, and a changed one stays changed", async () => {
    const s = await setup();
    await switchRule(s.owner, (await s.rule("speed")).id, { enabled: false });
    const { syncRules } = await import("@/core/notifications/rules/defaults");
    const count = async () => (await db.select().from(notificationRules).where(eq(notificationRules.workspaceId, s.workspaceId))).length;
    const before = await count();
    await syncRules(db, s.workspaceId);
    expect(await count()).toBe(before);
    await s.slow();
    expect(await s.outbox()).toEqual([]);
  });
});

describe("matching", () => {
  const rule = { enabled: true, category: "renewals" as const, kinds: [], ticketTypes: null, minSeverity: "info" as const, maxDays: null, siteScope: "all" as const, siteIds: [] };
  const news = { kind: "monitoring.expiring", severity: "warning" as const, siteId: "a", daysLeft: 30 };
  it.each([
    [{}, {}, true],
    [{ enabled: false }, {}, false],
    [{ category: "uptime" as const }, {}, false],
    [{ kinds: ["monitoring.renewed"] }, {}, false],
    [{ kinds: ["monitoring.expiring"] }, {}, true],
    [{ minSeverity: "critical" as const }, {}, false],
    // The end of something critical is news for whoever heard about its start.
    [{ minSeverity: "critical" as const }, { severity: "info" as const, weight: "critical" as const }, true],
    [{ maxDays: 14 }, {}, false],
    [{ maxDays: 30 }, {}, true],
    [{ maxDays: 14 }, { daysLeft: undefined }, true],
    [{ siteScope: "sites" as const, siteIds: ["b"] }, {}, false],
    [{ siteScope: "sites" as const, siteIds: ["a", "b"] }, {}, true],
    [{ siteScope: "sites" as const, siteIds: ["a"] }, { siteId: null }, false],
  ])("%#", (r, n, expected) => expect(ruleMatches({ ...rule, ...r }, { ...news, ...n })).toBe(expected));
});

describe("delivery", () => {
  it("merges the channels when several rules match: each person once", async () => {
    const s = await setup();
    const { user } = await s.ws.add("developer");
    const to: Target[] = [{ type: "user", id: user.id }];
    await s.change("uptime", { targets: to, channels: ["in_app"] });
    await saveRule(s.owner, null, { category: "uptime", name: "Again", targets: [...to, { type: "role", id: s.ws.owner.ctx.role.id }], channels: ["in_app", "email"], maxDays: "", escalateMinutes: "" });
    await s.down();
    expect(await s.outbox()).toEqual([`email ${user.email}`, `email ${s.owner.email}`].sort());
    expect((await s.inbox()).map((i) => i.email).sort()).toEqual([user.email, s.owner.email].sort());
  });

  it("a team with its own group gets one message there, and whoever connected their own Telegram too", async () => {
    const s = await setup();
    const [a, b, c] = [await s.ws.add("developer"), await s.ws.add("developer"), await s.ws.add("designer")];
    await s.chat(a.user.id, "11");
    await s.chat(b.user.id, "12");
    await s.chat(c.user.id, "13");
    const withGroup = await s.team("Dev", [a.user.id, b.user.id], { telegramChatId: "-555" });
    const without = await s.team("Design", [c.user.id]);
    await s.change("uptime", { targets: [{ type: "team", id: withGroup.id }, { type: "team", id: without.id }], channels: ["telegram"] });
    await s.down();
    expect(await s.outbox()).toEqual(["telegram -555", "telegram 11", "telegram 12", "telegram 13"]);
    expect(await s.inbox()).toEqual([]);
    expect(await categoriesOfTeams(s.owner)).toEqual({ [withGroup.id]: ["uptime"], [without.id]: ["uptime"] });
  });

  it("only people who may see the site", async () => {
    const s = await setup();
    const client = await s.ws.add("client");
    await s.change("uptime", { targets: [{ type: "everyone" }], channels: ["email"] });
    await s.down();
    expect(await s.outbox()).not.toContain(`email ${client.user.email}`);
  });

  it("a site can have its own people for a category", async () => {
    const s = await setup();
    const rahma = await s.ws.add("designer");
    await settings(s, { telegramChatId: "-1001" });
    await saveOverride(s.owner, { siteId: s.site.id, category: "uptime", targets: [{ type: "user", id: rahma.user.id }] });
    await s.down();
    // It is critical, so the Owners hear about it too.
    expect(await s.outbox()).toEqual([`email ${rahma.user.email}`, `email ${s.owner.email}`, "telegram -1001"].sort());
    await s.slow();
    expect((await s.outbox()).filter((o) => o.includes(rahma.user.email))).toHaveLength(1);
    expect(await s.outbox()).toHaveLength(5);
  });

  it("follows what people muted, but never for critical uptime", async () => {
    const s = await setup();
    await setMute(s.owner, "speed", "email", true);
    await setMute(s.owner, "uptime", "email", true);
    await s.slow();
    expect(await s.outbox()).toEqual([]);
    expect(await s.inbox()).toHaveLength(1);
    await s.down();
    expect(await s.outbox()).toEqual([`email ${s.owner.email}`]);
    await setMute(s.owner, "speed", "email", false);
    await s.slow();
    expect(await s.outbox()).toHaveLength(2);
    expect((await listMutes(s.owner)).find((m) => m.category === "uptime")).toMatchObject({ muted: ["email"], fixed: false });
    await expect(setMute(s.owner, "vault", "email", true)).rejects.toThrow("can't be switched off");
  });
});

describe("quiet hours", () => {
  it.each([
    ["2026-01-10T22:30:00Z", "00:00", "08:00", "2026-01-11T06:00:00Z"], // 00:30 in Cairo
    ["2026-01-10T21:30:00Z", "00:00", "08:00", null],
    ["2026-01-10T21:30:00Z", "22:00", "07:00", "2026-01-11T05:00:00Z"],
    ["2026-01-11T06:00:00Z", "00:00", "08:00", null],
    ["2026-01-10T22:30:00Z", "", "", null],
    // The clocks go forward that night: 08:00 is an hour earlier.
    ["2026-04-23T21:30:00Z", "22:00", "08:00", "2026-04-24T05:00:00Z"],
  ])("%s %s–%s", (now, from, to, end) => expect(quietUntil(new Date(now), "Africa/Cairo", from, to)?.toISOString() ?? null).toBe(end && new Date(end).toISOString()));

  it("keeps everything but critical back, and sends one summary after", async () => {
    const s = await setup();
    const now = new Date();
    const hm = (min: number) => new Date(now.getTime() + min * 60_000).toISOString().slice(11, 16);
    await settings(s, {});
    await saveQuietHours(await reload(s.owner), hm(-60), hm(120));
    await s.slow();
    await s.slow();
    await s.down();
    const sent: RenderedEvent[] = [];
    const senders: Senders = { ...silent, email: async (_, m) => void sent.push(m) };
    await dispatchNotifications(senders);
    expect(sent.map((m) => m.title)).toEqual([`🔴 ${s.site.domain} is down`]);
    // In the app they are at once.
    expect(await s.inbox()).toHaveLength(3);
    const held = and(eq(notifications.workspaceId, s.workspaceId), eq(notifications.status, "pending"));
    expect(await db.select().from(notifications).where(held)).toHaveLength(2);
    await db.update(notifications).set({ heldUntil: new Date(0), nextAttemptAt: new Date(0) }).where(held);
    await Promise.all([dispatchNotifications(senders), dispatchNotifications(senders)]);
    await dispatchNotifications(senders);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.title).toBe("🌙 2 updates from the quiet hours");
    expect(sent[1]!.lines).toHaveLength(2);
    expect(sent[1]!.lines[0]).toContain("Response time problem");
    // A single one goes out as it is.
    await s.slow();
    await db.update(notifications).set({ heldUntil: new Date(0), nextAttemptAt: new Date(0) }).where(held);
    await dispatchNotifications(senders);
    expect(sent[2]!.title).toContain("Response time problem");
  });

  it("needs both times", async () => {
    const s = await setup();
    await expect(saveQuietHours(s.owner, "22:00", "")).rejects.toThrow("both times");
    await expect(saveQuietHours(s.owner, "25:00", "07:00")).rejects.toThrow();
  });
});

describe("escalation", () => {
  async function late(s: Awaited<ReturnType<typeof setup>>) {
    const { eventEscalations } = await import("@/core/notifications/schema");
    await db.update(eventEscalations).set({ dueAt: new Date(0) }).where(eq(eventEscalations.workspaceId, s.workspaceId));
    await escalateDue();
  }

  it("tells the others when nobody is on it, once", async () => {
    const s = await setup();
    const dev = await s.ws.add("developer");
    await s.change("uptime", { targets: [{ type: "user", id: dev.user.id }], channels: ["in_app", "email"], escalateMinutes: 30, escalateTargets: [{ type: "role", id: s.owner.role.id }] });
    await s.down();
    await escalateDue();
    expect(await s.outbox()).toEqual([`email ${dev.user.email}`]);
    await late(s);
    await late(s);
    expect(await s.outbox()).toHaveLength(2);
    const titles: string[] = [];
    await dispatchNotifications({ ...silent, email: async (to, m) => void (to === s.owner.email && titles.push(m.title)) });
    expect(titles).toEqual([`Nobody is on it yet: 🔴 ${s.site.domain} is down`]);
    expect((await getInbox(s.owner)).items).toMatchObject([{ title: `Nobody is on it yet: ${s.site.domain} is down`, ack: expect.any(String) }]);
  });

  it("stops when someone is on it, or when it is over", async () => {
    const s = await setup();
    const dev = await s.ws.add("developer");
    await s.change("uptime", { targets: [{ type: "user", id: dev.user.id }], channels: ["email"], escalateMinutes: 30, escalateTargets: [{ type: "role", id: s.owner.role.id }] });
    await s.down();
    const [e] = await db.select().from(events).where(and(eq(events.workspaceId, s.workspaceId), eq(events.type, "monitoring.site_down"))).orderBy(events.createdAt);
    await ackEvent(dev.ctx, e!.id);
    await s.down();
    await db.update(events).set({ resolvedAt: new Date() }).where(and(eq(events.workspaceId, s.workspaceId), eq(events.dedupeKey, (await db.select().from(events).where(eq(events.workspaceId, s.workspaceId)).orderBy(asc(events.createdAt)))[1]!.dedupeKey)));
    await late(s);
    expect((await s.outbox()).filter((o) => o.includes(s.owner.email))).toEqual([]);
  });
});

describe("tickets", () => {
  it("a rule can also tell a team about every new ticket, without telling anyone twice", async () => {
    const s = await setup();
    vi.stubEnv("RESEND_API_KEY", "none");
    vi.stubEnv("EMAIL_FROM", "a@example.com");
    const [me, assignee, other] = [await s.ws.add("developer"), await s.ws.add("developer"), await s.ws.add("designer")];
    const team = await s.team("All", [me.user.id, assignee.user.id, other.user.id]);
    await saveRule(s.owner, null, { category: "tickets", name: "New ones", kinds: ["tickets.created"], targets: [{ type: "team", id: team.id }], channels: ["in_app", "email"], maxDays: "", escalateMinutes: "" });
    await createTicket(me.ctx, { siteId: s.site.id, type: "technical", title: "Fix it", assigneeId: assignee.user.id });
    expect((await s.inbox()).map((i) => `${i.email} ${i.title}`).sort()).toEqual([`${assignee.user.email} ${me.user.email} asked you for #1 Fix it`, `${other.user.email} ${me.user.email} opened #1 Fix it`, `${s.owner.email} ${me.user.email} opened #1 Fix it`].sort());
    expect(await s.outbox()).toEqual([`email ${assignee.user.email}`, `email ${other.user.email}`, `email ${s.owner.email}`].sort());
    vi.unstubAllEnvs();
  });
});

describe("settings", () => {
  it("only for people who manage them, and only with this workspace's people", async () => {
    const s = await setup();
    const other = await setup();
    const dev = await s.ws.add("developer");
    await expect(listRules(dev.ctx)).rejects.toThrow();
    const { id } = await s.rule("uptime");
    await expect(saveRule(other.owner, id, { category: "uptime", targets: [], channels: [], maxDays: "", escalateMinutes: "" })).rejects.toThrow("not found");
    await s.change("uptime", { targets: [{ type: "user", id: other.owner.id }, { type: "user", id: dev.user.id }] });
    expect((await s.rule("uptime")).targets).toEqual([{ type: "user", id: dev.user.id }]);
    await expect(deleteRule(s.owner, id)).rejects.toThrow("turned off");
    await expect(s.change("uptime", { escalateMinutes: 5, escalateTargets: [] })).rejects.toThrow("nobody is on it");
  });

  it("the preview uses the real resolver", async () => {
    const s = await setup();
    const client = await s.ws.add("client");
    await settings(s, { alertEmails: ["ops@example.com"], telegramChatId: "-1001" });
    expect(await previewRecipients(s.owner, { category: "uptime", targets: [{ type: "alert_list" }, { type: "user", id: client.user.id }], siteId: s.site.id })).toEqual({ people: ["ops@example.com"], groups: 1, depends: false });
    expect(await previewRecipients(s.owner, { category: "tickets", targets: [{ type: "ticket_assignee" }], siteId: null })).toEqual({ people: [], groups: 0, depends: true });
    const team = await s.team("One site", [s.owner.id], { siteScope: "sites", siteIds: [s.site.id] });
    const about = { category: "uptime" as const, targets: [{ type: "team" as const, id: team.id }] };
    expect(await previewRecipients(s.owner, { ...about, siteId: null })).toMatchObject({ people: [], depends: true });
    expect(await previewRecipients(s.owner, { ...about, siteId: s.site.id })).toMatchObject({ people: [s.owner.email], depends: false });
  });
});

it("says once a day that messages don't arrive, and not about itself", async () => {
  const s = await setup();
  await s.slow();
  const broken: Senders = { ...silent, email: async () => { throw new Error("rejected"); } };
  await db.update(notifications).set({ attempts: 7 }).where(eq(notifications.workspaceId, s.workspaceId));
  await dispatchNotifications(broken);
  await db.update(notifications).set({ attempts: 7, nextAttemptAt: new Date(0) }).where(and(eq(notifications.workspaceId, s.workspaceId), eq(notifications.status, "pending")));
  await dispatchNotifications(broken);
  const found = await db.select().from(events).where(and(eq(events.workspaceId, s.workspaceId), eq(events.type, "delivery.failing"))).orderBy(events.createdAt);
  expect(found).toHaveLength(1);
  expect(found[0]!.payload).toMatchObject({ channel: "email", recipient: s.owner.email, error: "rejected" });
});
