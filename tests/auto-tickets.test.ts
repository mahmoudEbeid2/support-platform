import { asc, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/core/db/client";
import { ackEvent } from "@/core/events/inbox";
import { events, notifications } from "@/core/events/schema";
import { closeEvents, emitEvent } from "@/core/events/service";
import { updateModuleSettings, updateWorkspaceSettings } from "@/core/settings/service";
import { siteAccess, sites } from "@/core/sites/schema";
import { problemInfo } from "@/modules/monitoring/problem-info";
import { syncAutoTickets, ticketsOfEvents } from "@/modules/tickets/auto";
import { ticketComments, tickets } from "@/modules/tickets/schema";
import { getTicket, replyToTicket, updateTicket } from "@/modules/tickets/service";
import { workLogEntries } from "@/modules/worklog/schema";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const MIN = 60_000;
async function setup() {
  const ws = await setupWorkspace();
  const owner = ws.owner.ctx;
  const site = await addSite(owner, `${unique("auto")}.com`);
  const workspaceId = ws.workspace.id;
  const dev = (await ws.add("developer")).ctx;
  await db.insert(siteAccess).values({ workspaceId, siteId: site.id, userId: dev.id, responsibility: "technical" });
  const emit = async (type: string, payload: Record<string, unknown>) => {
    const dedupeKey = unique("e");
    await emitEvent(db, { workspaceId, siteId: site.id, module: "monitoring", type: `monitoring.${type}`, dedupeKey, payload });
    return (await db.select().from(events).where(eq(events.dedupeKey, dedupeKey)).orderBy(events.createdAt))[0]!;
  };
  const down = (minutesAgo = 12) => emit("site_down", { check: "http", cause: "timeout while connecting", attempts: 3, since: new Date(Date.now() - minutesAgo * MIN).toISOString() });
  const solve = (type = "site_down") => closeEvents(db, { workspaceId, module: "monitoring", types: [`monitoring.${type}`], siteId: site.id });
  const sync = () => syncAutoTickets(workspaceId);
  const list = () => db.select().from(tickets).where(eq(tickets.workspaceId, workspaceId)).orderBy(asc(tickets.number));
  const work = () => db.select().from(workLogEntries).where(eq(workLogEntries.workspaceId, workspaceId));
  return { ws, owner, site, dev: await reload(dev), workspaceId, emit, down, solve, sync, list, work };
}

it("one ticket for each problem, closed when it is over, and a new one when it comes back", async () => {
  const s = await setup();
  const event = await s.down();
  await Promise.all([s.sync()]);
  await s.sync();
  const [first] = await s.list();
  expect(await s.list()).toHaveLength(1);
  expect(first).toMatchObject({ number: 1, title: "Site down", type: "technical", source: "monitoring", priority: "urgent", status: "new", assigneeId: s.dev.id, requesterId: null, siteId: s.site.id });
  expect(first!.description).toBe(`Timeout while connecting. We checked it 3 times to be sure.\n\nSee more under [Uptime](/sites/${s.site.id}/uptime).`);
  expect(await ticketsOfEvents(s.workspaceId, [event.id])).toEqual({ [event.id]: 1 });

  await s.solve();
  await s.sync();
  await s.sync();
  expect(await s.list()).toMatchObject([{ status: "done", doneAt: expect.any(Date) }]);
  const talk = (await getTicket(s.owner, 1)).entries;
  expect(talk).toMatchObject([{ kind: "comment", author: null, body: "Back online after 12 min" }, { kind: "change", actor: null, value: "done" }]);
  // Nobody touched it, so nobody worked on the site.
  expect(await s.work()).toEqual([]);

  // A person who opens it again keeps it open.
  await updateTicket(s.owner, 1, { status: "in_progress" });
  await s.sync();
  expect((await s.list())[0]!.status).toBe("in_progress");

  await s.down(3);
  await s.sync();
  const [, second] = await s.list();
  expect(second).toMatchObject({ number: 2, status: "new", previousTicketId: first!.id });
  expect(second!.description).toContain("This happened before, see #1.");
  expect((await getTicket(s.owner, 2)).description).toContain("see #1");
});

it("a problem someone worked on goes to the work log", async () => {
  const s = await setup();
  await s.down();
  await s.sync();
  await replyToTicket(s.dev, 1, { body: "Restarted the server" });
  await s.solve();
  await s.sync();
  expect(await s.work()).toMatchObject([{ type: "technical", title: "Site down", authorId: s.dev.id, ticketNumber: 1 }]);
});

it("Telegram and Urgent only for critical problems from monitoring", async () => {
  const s = await setup();
  await updateWorkspaceSettings(s.owner, { name: "Test", timezone: "UTC", settings: { alertEmails: [], telegramChatId: "-100123" } } as never);
  const telegram = async () => (await db.select({ type: events.type }).from(notifications).innerJoin(events, eq(events.id, notifications.eventId)).where(eq(notifications.workspaceId, s.workspaceId)))
    .filter((r) => r.type === "tickets.urgent_ticket").length;
  await s.down();
  await s.sync();
  expect(await telegram()).toBe(1);
  // The renewal is urgent too, but its ticket stays out of the group.
  await s.emit("expiry_urgent", { kind: "domain", id: s.site.id, name: s.site.domain, daysLeft: 3, expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() });
  await s.sync();
  expect((await s.list())[1]).toMatchObject({ source: "renewals", type: "domain", priority: "urgent", title: `Renew ${s.site.domain}` });
  await replyToTicket(s.owner, 1, { body: "@x hi" });
  expect(await telegram()).toBe(1);
});

it("the setting chooses which problems open one", async () => {
  const s = await setup();
  const slow = { check: "slow", cause: "It took 9 seconds", since: new Date().toISOString() };
  await s.emit("check_failing", slow);
  await s.sync();
  expect(await s.list()).toEqual([]);
  await updateModuleSettings(s.owner, "tickets", { autoSeverities: ["critical", "warning"] });
  await s.sync();
  expect(await s.list()).toMatchObject([{ title: "Loads slowly", priority: "normal" }]);
  // The same problem gets worse: the same ticket, now urgent.
  const domain = { kind: "domain", id: s.site.id, name: s.site.domain, expiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString() };
  await s.emit("expiry_soon", { ...domain, daysLeft: 20 });
  await s.sync();
  expect((await s.list())[1]).toMatchObject({ source: "renewals", priority: "normal" });
  await s.solve("expiry_soon");
  await s.emit("expiry_urgent", { ...domain, daysLeft: 6 });
  await s.sync();
  expect((await s.list()).map((t) => [t.priority, t.status])).toEqual([["normal", "new"], ["urgent", "new"]]);
  await updateModuleSettings(s.owner, "tickets", { autoSeverities: [] });
  await s.down();
  await s.sync();
  expect(await s.list()).toHaveLength(2);
});

it("nothing for archived sites, and tickets still close after the setting is off", async () => {
  const s = await setup();
  await s.down();
  await s.sync();
  await updateModuleSettings(s.owner, "tickets", { autoSeverities: [] });
  await s.solve();
  await s.sync();
  expect((await s.list())[0]!.status).toBe("done");
  await updateModuleSettings(s.owner, "tickets", { autoSeverities: ["critical"] });
  await db.update(sites).set({ archivedAt: new Date() }).where(eq(sites.id, s.site.id));
  await s.down(2);
  await s.sync();
  expect(await s.list()).toHaveLength(1);
});

it("\"I'm on it\" takes the ticket, also when it comes before the ticket", async () => {
  const s = await setup();
  const event = await s.down();
  await s.sync();
  await ackEvent(s.owner, event.id);
  expect(await s.list()).toMatchObject([{ assigneeId: s.owner.id, status: "in_progress" }]);
  await s.solve();
  await s.sync();
  const early = await s.down(1);
  await ackEvent(s.owner, early.id);
  await s.sync();
  expect((await s.list())[1]).toMatchObject({ assigneeId: s.owner.id, status: "in_progress" });
});

it("news that ends with \"I'm on it\" doesn't close its ticket", async () => {
  const s = await setup();
  await updateModuleSettings(s.owner, "tickets", { autoSeverities: ["critical", "warning"] });
  const event = await s.emit("registrar_changed", { from: "A", to: "B", name: s.site.domain });
  await s.sync();
  expect(await s.list()).toMatchObject([{ type: "domain" }]);
  await ackEvent(s.dev, event.id);
  await s.sync();
  expect(await s.list()).toMatchObject([{ status: "in_progress", assigneeId: s.dev.id }]);
  expect(await db.select().from(ticketComments).where(eq(ticketComments.workspaceId, s.workspaceId))).toEqual([]);
});

it("says how each kind of problem ended", () => {
  const at = new Date("2026-12-24T10:00:00Z");
  const say = (type: string, payload: Record<string, unknown>) => problemInfo({ id: "1", type: `monitoring.${type}`, severity: "critical", payload, createdAt: at, siteId: "s" }, { now: at, date: String }).solved(new Date("2026-12-24T12:00:00Z"));
  expect(say("site_down", { since: "2026-12-24T11:48:00Z" })).toBe("Back online after 12 min");
  expect(say("check_failing", { check: "slow", since: "2026-12-24T10:00:00Z" })).toBe("Solved after 2 h");
  expect(say("expiry_urgent", { kind: "ssl", name: "a.com", expiresAt: "2026-12-27T00:00:00Z" })).toBe("Not about to expire any more");
});
