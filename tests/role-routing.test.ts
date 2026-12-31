import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { notifications } from "@/core/events/schema";
import { inboxItems } from "@/core/inbox/schema";
import { whoHears } from "@/core/notifications/audience";
import { TICKET_TYPES, type Channel, type TicketType } from "@/core/notifications/categories";
import { DEFAULT_RULES, syncRules } from "@/core/notifications/rules/defaults";
import { routeNews, type News } from "@/core/notifications/rules/route";
import { listRules, previewRecipients, resetRule, saveOverride, saveRule, switchRule } from "@/core/notifications/rules/service";
import { notificationRules } from "@/core/notifications/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { roles } from "@/core/permissions/schema";
import { updateWorkspaceSettings } from "@/core/settings/service";
import { siteAccess } from "@/core/sites/schema";
import { setSitePeople } from "@/core/sites/service";
import { users, workspaceMembers } from "@/core/users/schema";
import { createTicket } from "@/modules/tickets/service";
import { kindDefs } from "@/registry";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

type Name = "owner" | "admin" | "developer" | "designer" | "client";
/** One person in each role, each with their own Telegram. */
async function world(keys: Name[] = ["admin", "developer", "designer", "client"]) {
  const ws = await setupWorkspace();
  const people = {} as Record<Name, CurrentUser>;
  people.owner = await reload(ws.owner.ctx);
  for (const key of keys) people[key] = (await ws.add(key)).ctx;
  for (const [key, u] of Object.entries(people)) await db.update(users).set({ name: key, telegramChatId: `tg-${u.id}` }).where(eq(users.id, u.id));
  const site = await addSite(people.owner, `${unique("s")}.example.com`);
  const id = ws.workspace.id;
  /** "in_app: admin, developer", for each channel. */
  const hears = async (n: Partial<News> & Pick<News, "kind">) => {
    const to = await routeNews(db, { workspaceId: id, siteId: site.id, severity: "warning", permission: PERMISSION[n.kind.split(".")[0]!]!, ...n });
    const name = (test: (u: CurrentUser) => boolean) => (Object.keys(people) as Name[]).find((k) => test(people[k])) ?? "group";
    const list = (names: string[]) => names.sort().join(" ");
    return {
      in_app: list(to.inApp.map((p) => name((u) => u.id === p.id))), email: list(to.emails.map((e) => name((u) => u.email.toLowerCase() === e))),
      telegram: list(to.chats.map((c) => name((u) => `tg-${u.id}` === c))), push: list(to.pushes.map((p) => name((u) => u.id === p))),
    } satisfies Record<Channel, string>;
  };
  const rule = async (key: string) => (await db.select().from(notificationRules).where(and(eq(notificationRules.workspaceId, id), eq(notificationRules.key, key))))[0]!;
  const group = () => updateWorkspaceSettings(people.owner, { name: "Test", timezone: "UTC", settings: { telegramChatId: "-100" } });
  return { ws, id, site, people, hears, rule, group };
}
const PERMISSION: Record<string, string> = { monitoring: "monitoring.read", links: "links.read", tickets: "tickets.read", vault: "vault.manage", core: "core.jobs.read" };
let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => { w = await world(); });

const TEAM = "admin developer";
const STAFF = "admin designer developer owner";
const all = (who: string, push = "") => ({ in_app: who, email: who, telegram: who, push });

describe("each kind of news reaches its roles", () => {
  it("what expires: everyone, and their devices from 7 days on", async () => {
    for (const daysLeft of [60, 30, 14, 8]) expect(await w.hears({ kind: "monitoring.expiring", daysLeft })).toEqual(all(STAFF));
    for (const daysLeft of [7, 1]) expect(await w.hears({ kind: "monitoring.expiring", daysLeft })).toEqual(all(STAFF, STAFF));
    expect(await w.hears({ kind: "monitoring.expired", severity: "critical", daysLeft: -1 })).toEqual(all(STAFF, STAFF));
  });

  it("technical problems: Developers and Admins, and what is critical also the Owners", async () => {
    const kinds = ["monitoring.down", "monitoring.blocked", "monitoring.slow", "monitoring.dns_changed", "monitoring.ssl_broken", "monitoring.provider_changed", "links.staging_down", "core.job", "monitoring.network"];
    for (const kind of kinds) {
      expect(await w.hears({ kind }), kind).toEqual(all(TEAM));
      expect(await w.hears({ kind, severity: "critical" }), kind).toEqual(all(`${TEAM} owner`, `${TEAM} owner`));
    }
    expect(await w.hears({ kind: "vault.mailbox_full", permission: "vault.read" })).toEqual(all(TEAM));
  });

  it("content: in the app and by email, on Telegram only when it is critical", async () => {
    for (const kind of [...kindDefs].filter(([, k]) => k.category === "content").map(([k]) => k)) {
      expect(await w.hears({ kind }), kind).toEqual({ in_app: TEAM, email: TEAM, telegram: "", push: "" });
      expect(await w.hears({ kind, severity: "critical" }), kind).toEqual(all(`${TEAM} owner`, "owner"));
    }
  });

  it("design: the Designers", async () => {
    for (const kind of ["links.new_version", "links.review_requested", "links.review_done", "links.stopped_opening", "links.page_status"]) expect(await w.hears({ kind }), kind).toEqual({ in_app: "designer", email: "designer", telegram: "", push: "" });
  });

  it("the vault: the Owners", async () => {
    expect(await w.hears({ kind: "vault.limit", severity: "critical" })).toEqual(all("owner", "owner"));
  });

  it("whoever is responsible for that part of the site hears about it too", async () => {
    await setSitePeople(w.people.owner, w.site.id, [{ userId: w.people.designer.id, responsibilities: ["technical"] }, { userId: w.people.developer.id, responsibilities: ["design"] }]);
    expect((await w.hears({ kind: "monitoring.down" })).email).toBe(`admin designer developer`);
    expect((await w.hears({ kind: "links.new_version" })).email).toBe("designer developer");
    expect((await w.hears({ kind: "monitoring.noindex" })).email).toBe(TEAM);
  });

  it("the Telegram group still gets what goes to Telegram", async () => {
    await w.group();
    expect((await w.hears({ kind: "monitoring.slow" })).telegram).toBe("admin developer group");
    expect((await w.hears({ kind: "monitoring.noindex" })).telegram).toBe("");
    expect((await w.hears({ kind: "links.new_version" })).telegram).toBe("");
    // The group is not a way to reach the Owners.
    expect((await w.hears({ kind: "monitoring.slow" })).email).toBe(TEAM);
  });

  it("Owners hear about what is critical also when a site has its own people", async () => {
    await saveOverride(w.people.owner, { siteId: w.site.id, category: "uptime", targets: [{ type: "user", id: w.people.designer.id }] });
    expect((await w.hears({ kind: "monitoring.down", severity: "critical" })).email).toBe("designer owner");
    expect((await w.hears({ kind: "monitoring.down" })).email).toBe("designer");
  });
});

describe("tickets by type", () => {
  const WHO: Record<TicketType, string> = { technical: TEAM, content: TEAM, design: "designer", domain: "admin owner", other: "admin" };
  const plus = (who: string, more: string) => [...new Set([...who.split(" "), more])].sort().join(" ");

  it("a new one and an urgent one", async () => {
    for (const ticketType of TICKET_TYPES) {
      expect(await w.hears({ kind: "tickets.created", severity: "info", ticketType }), ticketType).toEqual({ in_app: WHO[ticketType], email: WHO[ticketType], telegram: "", push: "" });
      for (const kind of ["tickets.created", "tickets.raised"]) expect(await w.hears({ kind, severity: "critical", ticketType }), ticketType).toEqual(all(plus(WHO[ticketType], "owner"), plus(WHO[ticketType], "owner")));
      // The person it is for, whatever their role.
      expect((await w.hears({ kind: "tickets.created", severity: "info", ticketType, assigneeId: w.people.developer.id })).email).toBe(plus(WHO[ticketType], "developer"));
    }
  });

  it("the monitor's own tickets don't repeat the problem", async () => {
    expect(await w.hears({ kind: "tickets.created", severity: "critical", ticketType: "technical", automatic: true })).toEqual(all(""));
  });

  it("really, when someone makes one", async () => {
    await setSitePeople(w.people.owner, w.site.id, [{ userId: w.people.designer.id, responsibilities: ["design"] }]);
    await createTicket(w.people.developer, { siteId: w.site.id, type: "design", title: "Banner" });
    const inbox = await db.select({ id: inboxItems.userId }).from(inboxItems).where(eq(inboxItems.workspaceId, w.id));
    expect(inbox).toEqual([{ id: w.people.designer.id }]);
    const mails = await db.select({ to: notifications.recipient }).from(notifications).where(and(eq(notifications.workspaceId, w.id), eq(notifications.channel, "email")));
    expect(mails).toEqual([{ to: w.people.designer.email }]);
  });

  it("a rule of their own can go by type, and all types is no filter", async () => {
    const save = (ticketTypes: TicketType[]) => saveRule(w.people.owner, null, { category: "tickets", name: "Mine", kinds: ["tickets.reply"], ticketTypes, targets: [{ type: "user", id: w.people.owner.id }], channels: ["push"], maxDays: "", escalateMinutes: "" });
    await save(["design", "domain"]);
    const reply = async (ticketType?: TicketType) => (await w.hears({ kind: "tickets.reply", ticketType })).push;
    expect([await reply("design"), await reply("domain"), await reply("technical"), await reply()]).toEqual(["owner", "owner", "", ""]);
    expect((await listRules(w.people.owner)).rules.find((r) => r.name === "Mine")!.ticketTypes).toEqual(["design", "domain"]);
    await save([...TICKET_TYPES]);
    expect(await reply("technical")).toBe("owner");
    await expect(save(["nope" as never])).rejects.toThrow();
    // Only tickets have a type.
    await saveRule(w.people.owner, null, { category: "speed", name: "Fast", ticketTypes: ["design"], targets: [{ type: "owners" }], channels: ["push"], maxDays: "", escalateMinutes: "" });
    expect((await listRules(w.people.owner)).rules.find((r) => r.name === "Fast")!.ticketTypes).toEqual([]);
  });
});

describe("a role that nobody has", () => {
  it("the Admins hear about it for now, and the settings say so", async () => {
    w = await world(["admin", "developer"]);
    expect((await w.hears({ kind: "links.new_version" })).email).toBe("admin");
    expect((await w.hears({ kind: "tickets.created", ticketType: "design", severity: "info" })).email).toBe("admin");
    expect((await listRules(w.people.owner)).empty).toEqual([{ role: "Designer (UX/UI)", instead: "Admin" }]);
    expect((await previewRecipients(w.people.owner, { category: "design", targets: (await w.rule("design")).targets, siteId: w.site.id })).people).toEqual(["admin"]);
    // Someone who can't sign in doesn't count.
    const { user, member } = await w.ws.add("designer");
    expect((await listRules(w.people.owner)).empty).toEqual([]);
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, user.id));
    expect((await listRules(w.people.owner)).empty).toHaveLength(1);
    await db.update(users).set({ disabledAt: null }).where(eq(users.id, user.id));
    await db.update(workspaceMembers).set({ status: "disabled" }).where(eq(workspaceMembers.id, member.id));
    expect((await w.hears({ kind: "links.new_version" })).email).toBe("admin");
  });

  it("without Admins it is the Owners, so nothing is lost", async () => {
    w = await world([]);
    for (const kind of ["monitoring.slow", "links.new_version", "monitoring.noindex"]) expect((await w.hears({ kind })).email, kind).toBe("owner");
    expect((await listRules(w.people.owner)).empty.map((e) => e.instead)).toEqual(["Owner", "Owner", "Owner"]);
  });

  it("a rule that is off gives no warning", async () => {
    w = await world(["admin", "developer"]);
    for (const r of (await listRules(w.people.owner)).rules.filter((x) => x.category === "design" || x.category === "tickets")) await switchRule(w.people.owner, r.id, { enabled: false });
    expect((await listRules(w.people.owner)).empty).toEqual([]);
  });
});

it("nobody hears about a site they can't see", async () => {
  for (const key of ["developer", "designer"] as const) await db.update(roles).set({ siteScope: "assigned" }).where(eq(roles.id, (await w.ws.role(key)).id));
  expect((await w.hears({ kind: "monitoring.expiring", daysLeft: 5 }))).toEqual(all("admin owner", "admin owner"));
  expect((await w.hears({ kind: "monitoring.down" })).email).toBe("admin");
  // They have the role, so nobody takes their place.
  expect((await w.hears({ kind: "links.new_version" })).email).toBe("");
  await db.insert(siteAccess).values({ workspaceId: w.id, siteId: w.site.id, userId: w.people.developer.id });
  expect((await w.hears({ kind: "monitoring.expiring", daysLeft: 5 })).email).toBe("admin developer owner");
  expect((await w.hears({ kind: "monitoring.down" })).email).toBe(TEAM);
});

describe("the default rules", () => {
  it("bring what nobody edited up to date, and leave the rest", async () => {
    // As the release before left it.
    const old = [{ type: "alert_list" as const }, { type: "site_responsible" as const, responsibility: "technical" as const }];
    for (const key of ["uptime", "content", "content.push"]) await db.update(notificationRules).set({ targets: old, name: "Old name", channels: ["push"] }).where(eq(notificationRules.id, (await w.rule(key)).id));
    await db.delete(notificationRules).where(and(eq(notificationRules.workspaceId, w.id), eq(notificationRules.key, "tickets.created.design")));
    await switchRule(w.people.owner, (await w.rule("content")).id, { channel: "email", on: true });
    await syncRules(db, w.id);
    expect((await w.rule("uptime")).targets).toContainEqual({ type: "role", id: (await w.ws.role("developer")).id });
    expect(await w.rule("content.push")).toMatchObject({ name: "Critical, on Telegram", channels: ["telegram"] });
    expect((await w.rule("tickets.created.design")).ticketTypes).toEqual(["design"]);
    expect(await w.rule("content")).toMatchObject({ targets: old, channels: ["email", "push"], name: "Old name" });
    const changed = async () => (await listRules(w.people.owner)).rules.filter((r) => r.changed).map((r) => r.id);
    expect(await changed()).toEqual([(await w.rule("content")).id]);
    await resetRule(w.people.owner, (await w.rule("content")).id);
    expect(await changed()).toEqual([]);
    expect((await w.hears({ kind: "monitoring.noindex" })).email).toBe(TEAM);
  });

  it("follow a role that is renamed", async () => {
    await db.update(roles).set({ name: "Engineers" }).where(eq(roles.id, (await w.ws.role("developer")).id));
    await syncRules(db, w.id);
    expect((await w.hears({ kind: "monitoring.down" })).email).toBe(TEAM);
    expect((await listRules(w.people.owner)).rules.some((r) => r.changed)).toBe(false);
  });

  it("have one key each, and kinds that exist", () => {
    expect(new Set(DEFAULT_RULES.map((r) => r.key)).size).toBe(DEFAULT_RULES.length);
    for (const r of DEFAULT_RULES) for (const k of r.kinds ?? []) expect(kindDefs.get(k)?.category, `${r.key} ${k}`).toBe(r.category);
  });
});

it("the preview in the settings shows the same", async () => {
  const { list } = await whoHears(w.people.owner, w.site.id);
  const names = Object.fromEntries(list.map((a) => [a.key, a.people.map((p) => p.name).sort().join(" ")]));
  expect(names).toMatchObject({
    down: `${TEAM} owner`, slow: TEAM, expiry: STAFF, content: TEAM, staging: TEAM, review: "designer", vault: "owner", job: `${TEAM} owner`,
    ticket: TEAM, ticket_design: "designer", ticket_content: TEAM, ticket_domain: "admin owner", ticket_other: "admin", ticket_urgent: `${TEAM} owner`,
  });
});
