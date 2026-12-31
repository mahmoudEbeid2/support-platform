import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/core/db/client";
import { emitEvent, renderEvent } from "@/core/events/service";
import { events, notifications } from "@/core/events/schema";
import { getInbox } from "@/core/inbox/service";
import { sendSample, whoHears } from "@/core/notifications/audience";
import { eventEmail } from "@/core/notifications/email/event-email";
import { dirOf, emailHtml, emailText } from "@/core/notifications/email/template";
import { previewEmails, sendPreview } from "@/core/notifications/preview";
import { setMute, switchRule, listRules } from "@/core/notifications/rules/service";
import { sampleEmails } from "@/core/notifications/samples";
import { type Email, testOutbox } from "@/core/notifications/send";
import { dispatchNotifications, realSenders } from "@/core/notifications/service";
import type { CurrentUser } from "@/core/permissions/can";
import { updateWorkspaceSettings } from "@/core/settings/service";
import { setSitePeople } from "@/core/sites/service";
import { users } from "@/core/users/schema";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const c = { to: "me@example.com", by: "Amr", workspace: "Dossira", timezone: "UTC" };
const all = sampleEmails(c, new Date("2026-12-28T10:00:00Z"));
const by = (key: string) => all.find((e) => e.key === key)!.email;

describe("the design of the emails", () => {
  it.each(all.map((e) => [e.key, e.email] as const))("%s has every part, as HTML and as text", (key, email) => {
    const html = emailHtml(email);
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain("max-width:600px");
    expect(html).toContain('name="color-scheme" content="light dark"');
    expect(html).toContain("Dossira");
    expect(html).not.toMatch(/undefined|\[object|<script|<img|var\(--/);
    // Every table that opens also closes.
    expect(html.split("<table").length).toBe(html.split("</table>").length);
    expect(html.split("<td").length).toBe(html.split("</td>").length);
    expect(emailText(email)).toMatchSnapshot(key);
    expect(email.subject).toMatchSnapshot(`${key} subject`);
  });

  it("the subject says what it is about", () => {
    expect(by("down").subject).toBe("[Down] Eurovet · eurovet.com.tr");
    expect(by("expiry").subject).toBe("[Expires in 7 days] eurovet.com.tr domain");
    expect(by("ticket").subject).toBe("[Ticket #12] The contact form doesn't send · Eurovet");
  });

  it("has a color for what it is about and one for how bad it is", () => {
    const colors = (e: Email) => [...emailHtml(e).matchAll(/height="6" bgcolor="(#\w+)"/g)].map((m) => m[1]);
    expect(colors(by("down"))).toEqual(["#4fd1e8", "#ff5f57"]);
    expect(colors(by("up"))).toEqual(["#4fd1e8", "#3dd68c"]);
    expect(colors(by("content"))).toEqual(["#ff8a3d", "#f5b544"]);
  });

  it("Arabic goes from right to left, and the rest doesn't", () => {
    expect(["مرحبا", "123 مرحبا", "Hello مرحبا", "123"].map(dirOf)).toEqual(["rtl", "rtl", "ltr", "ltr"]);
    const html = emailHtml(by("ticket_ar"));
    expect(html).toMatch(/dir="rtl" align="right"[^>]*>رد من عمرو/);
    expect(html).toMatch(/dir="ltr" align="left"[^>]*>Eurovet/);
  });

  it("writes what people typed as text, and opens only web links", () => {
    const html = emailHtml({ to: "", subject: "<b>x</b>", lines: ['"><img src=x>'], facts: [["Site", "<i>"]], actions: [{ label: "Go", href: "javascript:alert(1)" }] });
    expect(html).not.toMatch(/<b>x|<img|<i>|javascript:/);
  });

  it("says why it came, and when nobody is on it", () => {
    const e = { id: "1", type: "job.stale", severity: "critical" as const, payload: { label: "Uptime", staleAfterMinutes: 15 }, createdAt: new Date(), site: null };
    const mail = (extra: object) => eventEmail("core", e, renderEvent("core", e, "UTC"), { ...c, link: (p) => `https://app.test${p}`, ...extra });
    expect(mail({ reason: "System", escalated: true })).toMatchObject({ subject: '[Nobody is on it: System] Job "Uptime" is not running', why: "You got this because of the rule “System”.", preferences: "https://app.test/account#notifications" });
    expect(mail({ reason: "The alert list" }).why).toContain("on the alert list of Dossira");
  });
});

async function world() {
  const ws = await setupWorkspace();
  const owner = await reload(ws.owner.ctx);
  const { ctx } = await ws.add("developer");
  await db.update(users).set({ name: "Basma", telegramChatId: unique("9").replace(/\D/g, "") }).where(eq(users.id, ctx.id));
  const basma = await reload(ctx);
  const site = await addSite(owner, `${unique("eurovet")}.com`, { name: "Eurovet" });
  await setSitePeople(owner, site.id, [{ userId: basma.id, responsibilities: ["technical"] }]);
  return { ws, owner, basma, site, id: ws.workspace.id };
}

describe("who gets it right now", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeEach(async () => { w = await world(); });
  const row = async (user: CurrentUser, key: string, site: string | null) => (await whoHears(user, site)).list.find((a) => a.key === key)!;

  it("names the people, their addresses and the groups, as the rules send it", async () => {
    await updateWorkspaceSettings(w.owner, { name: "Test", timezone: "UTC", settings: { alertEmails: ["ops@example.com"], telegramChatId: "-100" } });
    const down = await row(w.owner, "down", w.site.id);
    expect(down.people).toContainEqual({ name: "Basma", email: w.basma.email, channels: expect.arrayContaining(["in_app", "email", "telegram", "push"]) as never });
    expect(down.people).toContainEqual({ name: "ops@example.com", email: null, channels: ["email"] });
    expect(down.groups).toEqual(["The group of the workspace"]);
    // By role, also without a site. What expires is for everyone.
    expect((await row(w.owner, "down", null)).people.map((p) => p.name)).toContain("Basma");
    expect((await row(w.owner, "expiry", null)).people.map((p) => p.name)).toEqual(expect.arrayContaining(["Basma", "ops@example.com"]));
    await setMute(w.basma, "renewals", "email", true);
    expect((await row(w.owner, "expiry", w.site.id)).people.find((p) => p.name === "Basma")!.channels).not.toContain("email");
    await expect(whoHears(w.basma, null)).rejects.toThrow();
  });

  it("says when nobody gets it, and what isn't set up", async () => {
    for (const r of (await listRules(w.owner)).rules.filter((x) => x.category === "speed")) await switchRule(w.owner, r.id, { enabled: false });
    expect(await row(w.owner, "slow", w.site.id)).toMatchObject({ people: [], groups: [] });
    await expect(sendSample(w.owner, "slow", w.site.id)).rejects.toThrow("Nobody would get this");
    expect((await whoHears(w.owner, null)).warnings).toMatchObject({ group: true });
  });

  it("a test reaches exactly those people, at once, and says that it is one", async () => {
    const said = await sendSample(w.owner, "down", w.site.id);
    expect(said).toContain("Basma (in the app, email, telegram, push)");
    expect((await getInbox(w.basma)).items[0]).toMatchObject({ title: "Test: Eurovet is down", category: "uptime" });
    const rows = await db.select().from(notifications).where(and(eq(notifications.workspaceId, w.id), eq(notifications.channel, "email")));
    expect(rows.map((r) => r.recipient).sort()).toEqual([w.basma.email, w.owner.email].sort());
    expect(rows.every((r) => r.heldUntil === null)).toBe(true);
    const got: Email[] = [];
    while (await dispatchNotifications({ telegram: async () => {}, push: async () => {}, email: async (_to, _m, _id, _o, mail) => void got.push(mail) }));
    const mine = got.find((m) => m.to === w.basma.email)!;
    expect(mine).toMatchObject({ subject: `[Test: Down] Eurovet · ${w.site.domain}`, tone: "critical", category: "uptime" });
    expect(mine.lines).toEqual([expect.stringContaining("Nothing is wrong")]);
    expect(mine.why).toContain("Uptime");
    expect(mine.facts!.filter(([l]) => l === "Site")).toHaveLength(1);
    // Nothing is open because of it.
    const [e] = await db.select().from(events).where(and(eq(events.workspaceId, w.id), eq(events.type, "news.sample"))).orderBy(events.createdAt);
    expect(e!.siteId).toBe(w.site.id);
    for (const key of ["expiry", "dns", "content", "staging", "mailbox", "ticket", "ticket_urgent", "mention", "vault", "job"]) expect(await sendSample(w.owner, key, w.site.id)).toContain("Sent to");
  });

  it("the rule that sent a real alert is in its email", async () => {
    const since = new Date().toISOString();
    await emitEvent(db, { workspaceId: w.id, siteId: w.site.id, module: "monitoring", type: "monitoring.site_down", dedupeKey: unique("d"), payload: { check: "http", cause: "HTTP 500", attempts: 3, since } });
    const before = testOutbox.length;
    while (await dispatchNotifications({ ...realSenders, telegram: async () => {}, push: async () => {} }));
    const mine = testOutbox.slice(before).find((m) => m.to === w.basma.email)!;
    expect(mine).toMatchObject({ subject: `[Down] Eurovet · ${w.site.domain}`, why: "You got this because of the rule “Uptime”.", title: "Eurovet is down" });
    expect(mine.lines[0]).toBe("HTTP 500. We checked it 3 times to be sure.");
  });

  it("only an Owner sees the preview, and the sample goes only to them", async () => {
    expect(previewEmails(w.owner).length).toBe(all.length);
    expect(() => previewEmails(w.basma)).toThrow();
    await expect(sendPreview(w.basma, "down")).rejects.toThrow();
    const before = testOutbox.length;
    expect(await sendPreview(w.owner, "down")).toContain(w.owner.email);
    expect(testOutbox.slice(before)).toMatchObject([{ to: w.owner.email, subject: "Sample: [Down] Eurovet · eurovet.com.tr" }]);
    vi.unstubAllEnvs();
  });
});
