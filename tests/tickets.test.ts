import { and, asc, eq, inArray } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { inboxItems } from "@/core/inbox/schema";
import { getInbox, markRead } from "@/core/inbox/service";
import type { CurrentUser } from "@/core/permissions/can";
import { workspaceModules } from "@/core/workspaces/schema";
import { roles } from "@/core/permissions/schema";
import { siteAccess } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { TICKET_TYPES } from "@/modules/tickets/constants";
import { remindDue } from "@/modules/tickets/due";
import { routeTicket } from "@/modules/tickets/people";
import { findMentions } from "@/core/text/mentions";
import { ticketComments, ticketEvents, tickets } from "@/modules/tickets/schema";
import { createTicket, deleteComment, getTicket, listTickets, newTicketOptions, previewRoute, replyToTicket, setWatcher, updateTicket } from "@/modules/tickets/service";
import { renderEvent } from "@/core/events/service";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

afterEach(() => void vi.unstubAllEnvs());

type Responsibility = NonNullable<(typeof siteAccess.$inferInsert)["responsibility"]>;

/** A site with a designer and a developer, and an owner of the workspace. */
async function team() {
  const ws = await setupWorkspace();
  // As in a workspace that shows designers only their own sites.
  await db.update(roles).set({ siteScope: "assigned" }).where(eq(roles.id, (await ws.role("designer")).id));
  const site = await addSite(ws.owner.ctx, `${unique("shop")}.com`);
  const give = async (user: CurrentUser, responsibility: Responsibility, siteId = site.id) => {
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId, userId: user.id, responsibility });
    return reload(user);
  };
  const named = async (key: "designer" | "developer" | "client", name: string) => {
    const { ctx } = await ws.add(key);
    await db.update(users).set({ name }).where(eq(users.id, ctx.id));
    return reload(ctx);
  };
  const rahma = await give(await named("designer", "Rahma Ali"), "design");
  const omar = await give(await named("developer", "Omar"), "technical");
  return { ws, site, owner: ws.owner.ctx, rahma, omar, give, named, workspaceId: ws.workspace.id };
}
const input = (siteId: string | null, extra = {}) => ({ siteId, type: "design" as const, title: "New banner", description: "", ...extra });

const emails = (workspaceId: string) =>
  db.select({ n: notifications, e: events }).from(notifications).innerJoin(events, eq(events.id, notifications.eventId)).where(eq(notifications.workspaceId, workspaceId)).orderBy(asc(notifications.createdAt));

describe("routing", () => {
  it("goes to the person responsible for the kind of work, then to the site's owner, then to an Owner", async () => {
    const { workspaceId, site, owner, rahma, omar, give, named } = await team();
    const route = (type: (typeof TICKET_TYPES)[number], siteId: string | null = site.id) => routeTicket(db, workspaceId, siteId, type);
    expect(await route("design")).toBe(rahma.id);
    expect(await route("technical")).toBe(omar.id);
    expect(await route("domain")).toBe(omar.id);
    // Nobody writes the content of this site, and it has no owner of its own.
    expect(await route("content")).toBe(owner.id);
    expect(await route("other")).toBe(owner.id);
    expect(await route("design", null)).toBe(owner.id);
    const lead = await give(await named("developer", "Lead"), "owner");
    expect(await route("content")).toBe(lead.id);
    expect(await route("other")).toBe(lead.id);
    expect(await route("design")).toBe(rahma.id);
  });

  it("skips people who can't open tickets", async () => {
    const { workspaceId, site, owner, rahma, give, named } = await team();
    // Clients have no access to tickets yet.
    await give(await named("client", "Client"), "content");
    expect(await routeTicket(db, workspaceId, site.id, "content")).toBe(owner.id);
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, rahma.id));
    expect(await routeTicket(db, workspaceId, site.id, "design")).toBe(owner.id);
  });

  it("the creator can choose someone else, but nobody without access to the site", async () => {
    const { ws, site, omar, rahma } = await team();
    expect((await createTicket(rahma, input(site.id, { assigneeId: omar.id }))).assigneeId).toBe(omar.id);
    const outsider = (await ws.add("designer")).ctx;
    await expect(createTicket(rahma, input(site.id, { assigneeId: outsider.id }))).rejects.toThrow("can't open tickets of this site");
    const route = await previewRoute(rahma, site.id, "technical");
    expect(route.assigneeId).toBe(omar.id);
    expect(route.people.map((p) => p.name)).not.toContain(outsider.email);
  });
});

it("numbers count up in each workspace, also at the same time", async () => {
  const [a, b] = [await team(), await team()];
  const made = await Promise.all(Array.from({ length: 6 }, () => createTicket(a.owner, input(a.site.id))));
  expect(made.map((t) => t.number).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6]);
  expect((await createTicket(b.owner, input(null))).number).toBe(1);
});

describe("whose turn it is", () => {
  it("a reply keeps the status, and sending back moves the turn in one step", async () => {
    const { site, rahma, omar } = await team();
    const { number } = await createTicket(rahma, input(site.id, { type: "technical" }));
    expect((await listTickets(omar)).find((t) => t.number === number)).toMatchObject({ mine: { turn: true, assigned: true }, unread: true });

    expect(await replyToTicket(omar, number, { body: "Looking" })).toMatchObject({ status: "new", waitingOnUserId: null });
    expect((await getTicket(omar, number)).sendBackTo).toEqual({ id: rahma.id, name: "Rahma Ali" });
    expect(await replyToTicket(omar, number, { body: "Which color?", sendBack: true })).toMatchObject({ status: "waiting", waitingOnUserId: rahma.id });
    expect((await listTickets(rahma)).find((t) => t.number === number)).toMatchObject({ status: "waiting", waitingOn: "Rahma Ali", mine: { turn: true } });
    expect((await listTickets(omar)).find((t) => t.number === number)!.mine.turn).toBe(false);
    // Plain: it still waits for Rahma.
    expect(await replyToTicket(rahma, number, { body: "Let me ask" })).toMatchObject({ status: "waiting", waitingOnUserId: rahma.id });
    expect(await replyToTicket(rahma, number, { body: "Blue", sendBack: true })).toMatchObject({ status: "waiting", waitingOnUserId: omar.id });

    const changes = (await getTicket(omar, number)).entries.flatMap((e) => (e.kind === "change" ? [[e.actor, e.value, e.waitingOn, e.onMe]] : []));
    expect(changes).toEqual([["Omar", "waiting", "Rahma Ali", false], ["Rahma Ali", "waiting", "Omar", true]]);
  });

  it("someone in between sends it to the one who works on it", async () => {
    const { site, rahma, omar, owner } = await team();
    const { number } = await createTicket(rahma, input(site.id, { type: "technical" }));
    expect((await getTicket(owner, number)).sendBackTo?.id).toBe(omar.id);
    expect(await replyToTicket(owner, number, { body: "Go on", sendBack: true })).toMatchObject({ waitingOnUserId: omar.id });
  });

  it("there is nobody to send it back to when one person does everything", async () => {
    const { owner } = await team();
    const { number } = await createTicket(owner, input(null));
    expect((await getTicket(owner, number)).sendBackTo).toBeNull();
    await expect(replyToTicket(owner, number, { body: "Hm", sendBack: true })).rejects.toThrow("nobody else");
    expect((await getTicket(owner, number)).entries).toEqual([]);
  });

  it("waiting names a colleague, or nobody when it waits on the client", async () => {
    const { site, rahma, omar, owner } = await team();
    const { number } = await createTicket(owner, input(site.id));
    expect(await updateTicket(owner, number, { status: "waiting", waitingOnUserId: omar.id })).toMatchObject({ waitingOnUserId: omar.id });
    expect(await updateTicket(owner, number, { status: "in_progress" })).toMatchObject({ status: "in_progress", waitingOnUserId: null });
    expect(await updateTicket(owner, number, { status: "waiting" })).toMatchObject({ waitingOnUserId: rahma.id });
    const alone = await createTicket(owner, input(null));
    expect(await updateTicket(owner, alone.number, { status: "waiting" })).toMatchObject({ status: "waiting", waitingOnUserId: null });
    // Chosen on purpose, although there is a colleague to wait on.
    const waits = await updateTicket(owner, number, { status: "waiting", waitingOnUserId: null });
    expect(waits.waitingOnUserId).toBeNull();
    expect((await listTickets(rahma)).find((t) => t.number === number)).toMatchObject({ waitingOn: null, mine: { turn: false } });
    const outsider = await team();
    await expect(updateTicket(owner, number, { status: "waiting", waitingOnUserId: outsider.omar.id })).rejects.toThrow("Choose who");
    await updateTicket(owner, number, { status: "done" });
    await expect(replyToTicket(rahma, number, { body: "x", sendBack: true })).rejects.toThrow("Reopen it first");
    expect(await replyToTicket(rahma, number, { body: "Thanks" })).toMatchObject({ status: "done" });
    expect(await updateTicket(owner, number, { status: "in_progress" })).toMatchObject({ doneAt: null });
  });
});

describe("notifications", () => {
  const kinds = async (u: CurrentUser) => (await getInbox(u)).items.map((i) => i.kind);
  /** What came with the new ticket. */
  const clear = async (workspaceId: string, people: CurrentUser[]) => {
    await db.delete(notifications).where(eq(notifications.workspaceId, workspaceId));
    await db.delete(inboxItems).where(inArray(inboxItems.userId, people.map((p) => p.id)));
  };

  it("tell each person once, and never the one who did it", async () => {
    const { site, rahma, omar, owner, workspaceId } = await team();
    const t = await createTicket(rahma, input(site.id, { type: "technical", description: "Ask @rahma ali or @Omar" }));
    // Assigned and mentioned, but one item.
    expect(await kinds(omar)).toEqual(["mention"]);
    // By email: the assignee, who is the only Developer, and the Owner, as nobody is an Admin. It went out at once.
    const first = await emails(workspaceId);
    expect(first.map((s) => `${s.n.channel} ${s.n.recipient}`).sort()).toEqual([`email ${omar.email}`, `email ${owner.email}`].sort());
    for (const s of first) expect(s.n.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(await kinds(rahma)).toEqual([]);
    await replyToTicket(omar, t.number, { body: "Done?", sendBack: true });
    await replyToTicket(omar, t.number, { body: "@Rahma Ali please" });
    expect((await kinds(rahma)).sort()).toEqual(["mention", "turn"]);
    // Only that there is one.
    expect(await kinds(owner)).toEqual(["created"]);
    expect(await getInbox(rahma)).toMatchObject({ unread: 2, tickets: 1, items: [{ href: `/tickets/${t.number}`, unread: true }, {}] });

    await markRead(rahma, { id: (await getInbox(rahma)).items[0]!.id });
    expect((await getInbox(rahma)).unread).toBe(1);
    await markRead(rahma, { subjectId: t.id });
    expect((await getInbox(rahma)).unread).toBe(0);
    await markRead(omar, "all");
    expect((await getInbox(omar)).unread).toBe(0);
  });

  it("email only the person whose turn it is and the mentioned ones, and group replies", async () => {
    const { site, rahma, omar, owner, workspaceId } = await team();
    const t = await createTicket(owner, input(site.id, { assigneeId: owner.id }));
    // Rahma is a Designer, so she hears that there is a design ticket. The owner did it.
    expect((await emails(workspaceId)).map((s) => s.n.recipient)).toEqual([rahma.email]);
    await clear(workspaceId, [rahma, omar]);
    // Rahma joins the talk, and it is not her turn.
    await replyToTicket(rahma, t.number, { body: "One" });
    await replyToTicket(omar, t.number, { body: "Two" });
    let sent = await emails(workspaceId);
    expect(sent.map((s) => s.n.recipient)).toEqual([owner.email]);
    expect(await kinds(rahma)).toEqual(["reply"]);
    const wait = sent[0]!.n.nextAttemptAt.getTime() - Date.now();
    expect(wait).toBeGreaterThan(4 * 60_000);
    expect(wait).toBeLessThanOrEqual(5 * 60_000 + 1000);
    const mail = renderEvent("tickets", { ...sent[0]!.e, site: null }, "UTC");
    expect(mail).toMatchObject({ title: `2 updates: #${t.number} New banner`, actions: [{ href: `https://support.test/tickets/${t.number}` }] });
    expect(mail.lines).toEqual([`Site: ${site.domain}`, "Rahma Ali replied: One", "Omar replied: Two"].map((l, i) => (i ? l.replace("replied:", "replied on:") : l)));

    // Another email for a mention, to that person alone.
    await replyToTicket(rahma, t.number, { body: "@Omar look" });
    sent = await emails(workspaceId);
    expect(sent.map((s) => s.n.recipient).sort()).toEqual([omar.email, owner.email].sort());
    // The owner answers, so their waiting email has nothing new for them.
    await replyToTicket(owner, t.number, { body: "Seen" });
    expect((await emails(workspaceId)).map((s) => s.n.recipient)).toEqual([omar.email]);
    // Five minutes are over: the next one starts a new email.
    await db.update(notifications).set({ nextAttemptAt: new Date(0) }).where(eq(notifications.workspaceId, workspaceId));
    await replyToTicket(rahma, t.number, { body: "@Omar again" });
    expect((await emails(workspaceId)).filter((s) => s.n.recipient === omar.email)).toHaveLength(2);
    // Normal tickets never reach Telegram.
    expect((await emails(workspaceId)).every((s) => s.n.channel === "email")).toBe(true);
  });

  it("only in the app while email isn't set up", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const { site, rahma, owner, workspaceId } = await team();
    await createTicket(owner, input(site.id));
    expect(await kinds(rahma)).toEqual(["assigned"]);
    expect(await emails(workspaceId)).toEqual([]);
  });

  it("the day before it is due, to whoever has the turn", async () => {
    const { site, rahma, owner, workspaceId } = await team();
    const now = new Date("2026-12-24T09:00:00Z");
    await createTicket(owner, input(site.id, { dueAt: "2026-12-25" }));
    await createTicket(owner, input(site.id, { dueAt: "2026-12-26" }));
    const done = await createTicket(owner, input(site.id, { dueAt: "2026-12-25" }));
    await updateTicket(owner, done.number, { status: "done" });
    await markRead(rahma, "all");
    expect(await remindDue(workspaceId, now)).toMatchObject({ processed: 1 });
    expect((await getInbox(rahma)).items.filter((i) => i.unread)).toMatchObject([{ kind: "due", title: expect.stringContaining("Due tomorrow: #1") }]);
  });

  it("news about a site someone lost don't show any more", async () => {
    const { site, rahma, owner } = await team();
    await createTicket(owner, input(site.id));
    await db.delete(siteAccess).where(eq(siteAccess.userId, rahma.id));
    expect(await getInbox(await reload(rahma))).toMatchObject({ unread: 0, items: [] });
  });
});

it("finds mentions, but not in code, in emails or in longer names", () => {
  const people = [{ id: "1", name: "Rahma", email: "" }, { id: "2", name: "Rahma Ali", email: "" }, { id: "3", name: "رحمة", email: "" }, { id: "4", name: "a+b@c.com", email: "" }];
  expect(findMentions("Hi @rahma ali!", people)).toEqual(["2"]);
  expect(findMentions("@Rahma, @Rahma Ali", people)).toEqual(["1", "2"]);
  expect(findMentions("@Rahmani me@rahma.com `@Rahma`\n```\n@Rahma\n```", people)).toEqual([]);
  expect(findMentions("يا @رحمة شوفي (@a+b@c.com)", people)).toEqual(["3", "4"]);
  expect(findMentions("@Rahma", [])).toEqual([]);
});

describe("permissions", () => {
  it("each role does what it may, and only on its sites", async () => {
    const { ws, site, rahma, omar, owner, give, named } = await team();
    const other = await addSite(owner, `${unique("other")}.com`);
    const mine = await createTicket(owner, input(site.id));
    const hidden = await createTicket(owner, input(other.id));
    const general = await createTicket(owner, input(null));

    // The designer: read, create and reply.
    expect((await listTickets(rahma)).map((t) => t.number)).toEqual([mine.number]);
    await expect(getTicket(rahma, hidden.number)).rejects.toThrow("not found");
    await expect(replyToTicket(rahma, hidden.number, { body: "x" })).rejects.toThrow("not found");
    await expect(createTicket(rahma, input(other.id))).rejects.toThrow();
    await expect(createTicket(rahma, input(null))).rejects.toThrow("Choose a site");
    await expect(updateTicket(rahma, mine.number, { status: "done" })).rejects.toThrow("permission");
    await expect(updateTicket(rahma, mine.number, { priority: "urgent" })).rejects.toThrow("permission");
    expect((await getTicket(rahma, mine.number)).may).toEqual({ reply: true, manage: false });
    expect(await newTicketOptions(rahma)).toMatchObject({ withoutSite: false, sites: [{ id: site.id }] });

    // The developer: everything.
    expect((await getTicket(omar, mine.number)).may.manage).toBe(true);
    await updateTicket(omar, mine.number, { priority: "high", dueAt: "2027-01-05", clientVisible: true });
    expect(await getTicket(omar, mine.number)).toMatchObject({ priority: "high", clientVisible: true, dueAt: new Date("2027-01-05T00:00:00Z") });
    await updateTicket(omar, mine.number, { dueAt: null });
    expect((await getTicket(omar, mine.number)).dueAt).toBeNull();

    // Clients: nothing yet.
    const client = await give(await named("client", "Client"), "owner");
    await expect(listTickets(client)).rejects.toThrow("permission");
    await expect(getTicket(client, mine.number)).rejects.toThrow("not found");
    expect(await newTicketOptions(client)).toBeNull();

    // Another workspace, and one that turned the module off.
    await expect(getTicket((await setupWorkspace()).owner.ctx, general.number)).rejects.toThrow("not found");
    await db.update(workspaceModules).set({ enabled: false }).where(and(eq(workspaceModules.workspaceId, ws.workspace.id), eq(workspaceModules.module, "tickets")));
    await expect(listTickets(await reload(owner))).rejects.toThrow("permission");
  });

  it("internal replies are hidden from people without internal access", async () => {
    const { site, rahma, owner, ws } = await team();
    const t = await createTicket(owner, input(site.id));
    await db.insert(ticketComments).values({ workspaceId: ws.workspace.id, ticketId: t.id, authorId: owner.id, body: "secret", internal: true });
    const bodies = async (u: CurrentUser) => (await getTicket(u, t.number)).entries.flatMap((e) => (e.kind === "comment" ? [e.body] : []));
    expect(await bodies(owner)).toEqual(["secret"]);
    const without = { ...rahma, permissions: new Set([...rahma.permissions].filter((p) => p !== "core.sites.internal")) };
    expect(await bodies(without)).toEqual([]);
  });

  it("deleting a reply takes its text away and says who did it", async () => {
    const { site, rahma, omar, owner, workspaceId } = await team();
    const t = await createTicket(owner, input(site.id));
    await replyToTicket(rahma, t.number, { body: "oops" });
    const [c] = await db.select().from(ticketComments).where(eq(ticketComments.ticketId, t.id));
    await expect(deleteComment(rahma, t.number, c!.id)).rejects.toThrow("permission");
    await deleteComment(omar, t.number, c!.id);
    expect((await getTicket(rahma, t.number)).entries).toMatchObject([{ body: "", deleted: { by: "Omar" } }]);
    await expect(deleteComment(omar, t.number, c!.id)).rejects.toThrow("not found");
    const log = await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, workspaceId), eq(activityLog.targetType, "ticket"))).orderBy(asc(activityLog.createdAt));
    expect(log.map((l) => l.action)).toEqual(["ticket.create", "ticket.comment_delete"]);
    expect(JSON.stringify(log)).not.toContain("oops");
    expect((await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id))).map((e) => e.kind)).toEqual(["created", "comment_deleted"]);
  });

  it("empty messages and wrong input are refused", async () => {
    const { site, owner } = await team();
    await expect(createTicket(owner, input(site.id, { title: " " }))).rejects.toThrow("Enter a title");
    await expect(createTicket(owner, input(site.id, { files: [crypto.randomUUID()] }))).rejects.toThrow("not there any more");
    expect(await db.select().from(tickets).where(eq(tickets.siteId, site.id))).toEqual([]);
    const t = await createTicket(owner, input(site.id));
    await expect(replyToTicket(owner, t.number, { body: "  " })).rejects.toThrow("Write something");
  });
});

describe("labels", () => {
  it("keep one spelling, and are suggested only from tickets this person sees", async () => {
    const { site, owner, rahma } = await team();
    const hidden = await addSite(owner, `${unique("hidden")}.com`);
    await createTicket(owner, input(hidden.id, { labels: ["Secret plan"] }));
    const first = await createTicket(owner, input(site.id, { labels: ["Black Friday", " black   friday ", "SEO"] }));
    expect(first.labels).toEqual(["Black Friday", "SEO"]);
    const second = await createTicket(rahma, input(site.id, { labels: ["BLACK FRIDAY"] }));
    expect(second.labels).toEqual(["Black Friday"]);
    expect((await newTicketOptions(rahma))!.labels).toEqual(["Black Friday", "SEO"]);
    expect((await newTicketOptions(owner))!.labels).toEqual(["Black Friday", "Secret plan", "SEO"]);
    const other = await setupWorkspace();
    expect((await newTicketOptions(other.owner.ctx))!.labels).toEqual([]);

    await updateTicket(owner, first.number, { labels: ["seo", "Banner"] });
    const view = await getTicket(owner, first.number);
    expect(view.labels).toEqual(["SEO", "Banner"]);
    expect(view.entries).toMatchObject([{ what: "labels", value: "SEO, Banner" }]);
    // The same ones again change nothing.
    await updateTicket(owner, first.number, { labels: ["SEO", "Banner"] });
    expect((await getTicket(owner, first.number)).entries).toHaveLength(1);
    await expect(updateTicket(owner, first.number, { labels: Array.from({ length: 11 }, (_, i) => `l${i}`) })).rejects.toThrow("At most 10");
  });
});

describe("following", () => {
  it("brings the replies and the status, once each, and stops", async () => {
    const { site, owner, rahma, omar } = await team();
    const { number } = await createTicket(owner, input(site.id));
    const heard = async () => (await getInbox(omar)).items.map((i) => i.title.split(" #")[0]!.replace(owner.email, "Owner")).filter((t) => t !== "Owner opened");
    await replyToTicket(owner, number, { body: "Hello" });
    expect(await heard()).toEqual([]);
    await setWatcher(omar, number, omar.id, true);
    await setWatcher(omar, number, omar.id, true);
    expect((await getTicket(omar, number)).watchers).toEqual([{ id: omar.id, name: "Omar" }]);
    await replyToTicket(owner, number, { body: "Again" });
    await updateTicket(owner, number, { status: "in_progress" });
    expect((await heard()).sort()).toEqual(["Owner replied on", "Owner started on"]);
    await setWatcher(omar, number, omar.id, false);
    await updateTicket(owner, number, { status: "done" });
    expect(await heard()).toHaveLength(2);
    // Rahma only replies. She may follow, but not decide for others.
    await setWatcher(rahma, number, rahma.id, true);
    await expect(setWatcher(rahma, number, omar.id, true)).rejects.toThrow();
  });

  it("is only for people who can open the ticket", async () => {
    const { site, owner, rahma, named } = await team();
    const { number } = await createTicket(owner, input(site.id));
    const client = await named("client", "Client");
    await expect(setWatcher(owner, number, client.id, true)).rejects.toThrow("can't open");
    const general = await createTicket(owner, input(null));
    await expect(setWatcher(rahma, general.number, rahma.id, true)).rejects.toThrow("not found");
  });
});
