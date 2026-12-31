import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { actionSentence } from "@/app/(app)/sites/[id]/history/sentence";
import { logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { ackEvent } from "@/core/events/inbox";
import { emitEvent } from "@/core/events/service";
import { events } from "@/core/events/schema";
import { setSiteStatus } from "@/core/sites/service";
import { siteAccess } from "@/core/sites/schema";
import { markRenewed, saveRenewal } from "@/modules/monitoring/renewals";
import { createTicket, updateTicket } from "@/modules/tickets/service";
import { logWork } from "@/modules/worklog/service";
import { getSiteHistory, mergeHistory, type HistoryAction } from "@/modules/monitoring/site-history";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

describe("mergeHistory", () => {
  const e = (id: string, minute: number) => ({ id, at: new Date(minute * 60_000) });
  const ids = (r: { entries: { id: string }[] }) => r.entries.map((x) => x.id).join("");
  it("puts the lists together, the newest first", () => {
    const r = mergeHistory([{ entries: [e("a", 9), e("c", 5)], end: null }, { entries: [e("b", 7), e("d", 1)], end: null }], 10);
    expect([ids(r), r.more]).toEqual(["abcd", false]);
    const short = mergeHistory([{ entries: [e("a", 9), e("c", 5)], end: null }, { entries: [e("b", 7)], end: null }], 2);
    expect([ids(short), short.more]).toEqual(["ab", true]);
  });
  it("shows nothing older than what every list was read to", () => {
    // There is more after `b`, and it can be newer than `d`.
    const r = mergeHistory([{ entries: [e("a", 9), e("b", 6)], end: new Date(6 * 60_000) }, { entries: [e("c", 8), e("d", 2)], end: null }], 10);
    expect([ids(r), r.more]).toEqual(["acb", true]);
  });
  it("can be empty", () => expect(mergeHistory([], 10)).toEqual({ entries: [], more: false }));
});

describe("getSiteHistory", () => {
  it("joins problems, the team and renewals of one site, for those who may see them", async () => {
    const ws = await setupWorkspace();
    const owner = ws.owner.ctx;
    const [site, other] = [await addSite(owner, `${unique("h")}.com`), await addSite(owner, `${unique("o")}.com`)];
    const problem = { workspaceId: ws.workspace.id, module: "monitoring", type: "monitoring.check_critical", payload: { check: "noindex", cause: "hidden", since: new Date().toISOString() } };
    await emitEvent(db, { ...problem, siteId: site.id, dedupeKey: "1" });
    await emitEvent(db, { ...problem, siteId: other.id, dedupeKey: "2" });
    const [event] = await db.select().from(events).where(eq(events.siteId, site.id)).orderBy(events.createdAt);
    await ackEvent(owner, event!.id);
    await setSiteStatus(owner, site.id, "paused");
    await setSiteStatus(owner, other.id, "paused");
    await logUserAction(db, owner, { action: "job.run", target: { type: "site", id: site.id } });
    const plan = await saveRenewal(owner, null, { kind: "hosting", name: "Plan", renewsAt: "2027-01-10", cost: "", currency: "", ownerId: "", siteId: site.id, notes: "" });
    await markRenewed(owner, plan.id, "2028-01-10");

    const read = async (user: typeof owner, show: "problems" | "team" | "renewals" | null = null, limit = 50) => {
      const r = await getSiteHistory(user, site, { show, limit });
      return { more: r.more, list: r.entries.map((e) => (e.by === "person" ? e.action : e.title)) };
    };
    // The renewal is there once: who did it, not the notice about it too.
    expect(await read(owner)).toEqual({ more: false, list: ["renewal.renew", "renewal.create", "site.pause", "event.ack", "Hidden from Google", "site.create"] });
    expect((await read(owner, "problems")).list).toEqual(["Hidden from Google"]);
    expect((await read(owner, "team")).list).toEqual(["site.pause", "event.ack", "site.create"]);
    expect((await read(owner, "renewals")).list).toEqual(["renewal.renew", "renewal.create"]);
    expect(await read(owner, null, 2)).toEqual({ more: true, list: ["renewal.renew", "renewal.create"] });

    // A client sees what happened, not who did what.
    const client = await ws.add("client");
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: site.id, userId: client.ctx.id });
    const limited = await reload(client.ctx);
    expect((await read(limited)).list).toEqual(["Plan was renewed", "Hidden from Google"]);
    expect((await read(limited, "team")).list).toEqual([]);
    await expect(getSiteHistory(limited, other, { limit: 5 })).rejects.toThrow();
  });
});

describe("actionSentence", () => {
  const say = (action: string, data: HistoryAction["data"] = null, o: Partial<HistoryAction> = {}) => actionSentence({ person: "Rahma", action, target: "example.com", data, problem: null, ...o });
  it("says who did what, in plain words", () => {
    expect(say("site.pause")).toEqual({ title: "Rahma paused the site", hint: null });
    expect(say("event.ack", { siteId: "x" }, { problem: "Site went down" })).toEqual({ title: "Rahma is on it: site went down", hint: null });
    expect(say("monitoring.settings_change", { slow: { from: 1, to: 2 }, http: { from: 1, to: 2 } })).toEqual({ title: "Rahma changed the checks of this site", hint: "Changed: Response time, HTTP" });
    expect(say("site.update", { name: { from: "a", to: "b" }, access: { from: [], to: [{ userId: "x" }] } }).hint).toBe("Changed: name, team");
    expect(say("monitoring.accept_change", { kind: "sitemap" }).hint).toBe("The missing pages were removed on purpose");
    expect(say("renewal.renew", { renewsAt: { from: "2027-01-10", to: "2028-01-10" } }, { target: "Plan" })).toEqual({ title: "Rahma renewed Plan", hint: "Date: 10 Jan 2027 → 10 Jan 2028" });
    expect(say("monitoring.manual_expiry", { date: { from: null, to: "2027-05-01T00:00:00.000Z" } })).toEqual({ title: "Rahma set the domain's expiry date", hint: "Date: nothing → 01 May 2027" });
  });
  it("never repeats a login or notes", () => {
    const { hint } = say("monitoring.where_we_pay", { company: { from: null, to: "Natro" }, loginChanged: true, notesChanged: true });
    expect(hint).toBe("Changed: company, login, notes");
  });
});

it("shows the tickets and the work log of the site, only to those who may see them", async () => {
  const ws = await setupWorkspace();
  const owner = ws.owner.ctx;
  const [site, other] = [await addSite(owner, `${unique("h")}.com`), await addSite(owner, `${unique("o")}.com`)];
  const ticket = await createTicket(owner, { siteId: site.id, type: "design", title: "New banner" });
  await createTicket(owner, { siteId: other.id, type: "design", title: "Elsewhere" });
  await updateTicket(owner, ticket.number, { priority: "high" });
  await logWork(owner, site.id, { type: "seo", title: "New titles", doneAt: "2026-01-02" });
  const read = async (user = owner, show: Parameters<typeof getSiteHistory>[2]["show"] = null) => {
    const { entries, shows } = await getSiteHistory(user, site, { show, limit: 50 });
    return { shows, said: entries.flatMap((e) => (e.by === "person" ? [actionSentence(e)] : [])) };
  };
  const tickets = await read(owner, "tickets");
  expect(tickets.said.map((s) => s.title)).toEqual([expect.stringMatching(/changed the ticket #1 New banner$/), expect.stringMatching(/opened the ticket #1 New banner$/)]);
  expect(tickets.said.map((s) => s.hint)).toEqual(["Priority: Normal → High", null]);
  expect((await read(owner, "work")).said).toEqual([{ title: expect.stringMatching(/logged work: New titles$/), hint: null }]);
  expect((await read(owner, "team")).said.some((s) => /ticket|logged/.test(s.title))).toBe(false);
  expect(tickets.shows).toEqual(["problems", "team", "renewals", "tickets", "work"]);

  const { ctx } = await ws.add("developer");
  const without = { ...ctx, permissions: new Set([...ctx.permissions].filter((p) => !p.startsWith("tickets.") && !p.startsWith("worklog."))) };
  const plain = await read(without);
  expect(plain.shows).not.toContain("tickets");
  expect(plain.said.some((s) => /ticket|logged/.test(s.title))).toBe(false);
});
