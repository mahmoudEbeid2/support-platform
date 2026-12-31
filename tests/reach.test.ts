import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { emitEvent } from "@/core/events/service";
import type { Fetcher } from "@/core/http/safe-fetch";
import type { ReachDeps } from "@/modules/monitoring/reach/check";
import { checkHost } from "@/modules/monitoring/reach/external";
import { isItDown } from "@/modules/monitoring/reach/service";
import { FLUSH, replyText, verdictOf, type Place, type ReachResult } from "@/modules/monitoring/reach/words";
import { reachChecks } from "@/modules/monitoring/schema";
import { updateModuleSettings } from "@/core/settings/service";
import { monitoringDefaults } from "@/modules/monitoring/config";
import { attachToProblem, syncAutoTickets } from "@/modules/tickets/auto";
import { tickets } from "@/modules/tickets/schema";
import { createTicket, getTicket } from "@/modules/tickets/service";
import { addSite, setupWorkspace } from "./helpers";

const reply = (status: number, body = "", url = "") => ({ status, url, headers: new Headers(), body });
const place = (state: Place["state"], name = "X"): Place => ({ name, state, ms: 1, ip: null, note: "" });
const ours = (state: ReachResult["ours"]["state"]) => ({ state, note: "", ms: 1 });

describe("the verdict", () => {
  const of = (o: ReachResult["ours"]["state"], ...places: Place["state"][]) => verdictOf({ ours: ours(o), external: { state: places.length ? "done" : "off", places: places.map((p) => place(p)) } });
  it("puts our server and the others together", () => {
    expect([of("up"), of("down"), of("blocked"), of("unsure")]).toEqual(["up", "down", "up", "unsure"]);
    expect([of("up", "up", "unknown"), of("down", "down", "down"), of("down", "up", "up"), of("up", "down", "up"), of("unsure", "up")]).toEqual(["up", "down", "partly", "partly", "up"]);
    // One place of many has a bad day.
    expect([of("up", "up", "up", "up", "down"), of("down", "up", "up", "up", "up")]).toEqual(["up", "partly"]);
  });
});

describe("the service that looks from other countries", () => {
  const nodes = { "de1.node": ["de", "Germany", "Nuremberg", "1.1.1.1", "AS1"], "tr1.node": ["tr", "Turkey", "Istanbul", "1.1.1.2", "AS2"], "us1.node": ["us", "USA", "Dallas", "1.1.1.3", "AS3"], "ir1.node": ["ir", "Iran", "Tehran", "1.1.1.4", "AS4"] };
  const start = JSON.stringify({ ok: 1, request_id: "abc1", permanent_link: "x", nodes });
  const run = (get: Fetcher) => checkHost.check("https://one.example.com", { get, signal: new AbortController().signal, waitMs: 0 });

  it("waits for the slow ones and reads every kind of answer", async () => {
    let asks = 0;
    const seen: string[] = [];
    const places = await run(async (url) => {
      seen.push(url);
      if (url.includes("check-http")) return reply(200, start);
      return reply(200, JSON.stringify({ "de1.node": [[1, 0.13, "OK", "200", "9.9.9.9"]], "tr1.node": ++asks < 3 ? null : [[0, 0.2, "Connection timed out", null, null]], "us1.node": [[0, 0.1, "Forbidden", "403", "9.9.9.9"]], "ir1.node": asks < 2 ? null : [[0, 0.3, "Server Error", "500", "9.9.9.9"]] }));
    });
    expect(asks).toBe(3);
    expect(seen[0]).toBe("https://check-host.net/check-http?host=https%3A%2F%2Fone.example.com&max_nodes=10");
    expect(places).toEqual([
      { name: "Germany, Nuremberg", state: "up", ms: 130, ip: "9.9.9.9", note: "HTTP 200" },
      { name: "Iran, Tehran", state: "down", ms: 300, ip: "9.9.9.9", note: "HTTP 500" },
      { name: "Turkey, Istanbul", state: "down", ms: 200, ip: null, note: "Connection timed out" },
      { name: "USA, Dallas", state: "up", ms: 100, ip: "9.9.9.9", note: "Answers, but refuses robots (HTTP 403)" },
    ]);
  });
  it("is null when it fails in any way", async () => {
    expect(await run(async () => { throw new Error("no route"); })).toBeNull();
    expect(await run(async () => reply(503))).toBeNull();
    expect(await run(async () => reply(200, "<html>"))).toBeNull();
    expect(await run(async () => reply(200, JSON.stringify({ ok: 0, error: "limit_exceeded" })))).toBeNull();
    expect(await run(async (url) => (url.includes("check-http") ? reply(200, start) : reply(500)))).toBeNull();
    // An id that would lead to another address is not used.
    expect(await run(async () => reply(200, start.replace("abc1", "../x")))).toBeNull();
  });
});

describe("the reply", () => {
  const r: ReachResult = { verdict: "up", host: "one.example.com", ours: ours("up"), external: { state: "done", places: [place("up"), place("up")] }, ips: ["9.9.9.9"] };
  it("has the exact commands in every language", () => {
    for (const lang of ["ar", "en", "tr"] as const) {
      const text = replyText(lang, r);
      for (const part of [FLUSH.windows, FLUSH.mac, "nslookup one.example.com", "9.9.9.9", "3"]) expect(text, lang).toContain(part);
    }
    expect(replyText("en", { ...r, ips: [], external: { state: "off", places: [] } })).not.toMatch(/nslookup|places/);
  });
});

describe("a run", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let site: { id: string };
  let up: boolean, external: Place[] | null, asked: number;
  const deps = (): ReachDeps => ({
    retryMs: 0, resolve: async () => ["9.9.9.9"], provider: { name: "test", check: async () => { asked++; return external; } },
    get: async (url) => (url.includes("one.example.com") && !up ? reply(502, "", url) : reply(200, "<html><body>Hello</body></html>", url)),
  });
  const run = (o = {}, user = ws.owner.ctx) => isItDown(user, site.id, o, deps());
  const turnOn = () => updateModuleSettings(ws.owner.ctx, "monitoring", { ...monitoringDefaults, externalCheck: true });
  beforeEach(async () => {
    ws = await setupWorkspace();
    site = await addSite(ws.owner.ctx, "one.example.com");
    [up, external, asked] = [true, [place("up")], 0];
  });

  it("never asks the other service while it is off, and says so when it fails", async () => {
    expect((await run()).result).toMatchObject({ verdict: "up", external: { state: "off", places: [] }, ips: ["9.9.9.9"] });
    expect(asked).toBe(0);
  });
  it("still answers when the service fails", async () => {
    await turnOn();
    external = null;
    up = false;
    expect((await run()).result).toMatchObject({ verdict: "down", ours: { state: "down", note: "server error (HTTP 502)" }, external: { state: "failed" } });
    expect(asked).toBe(1);
  });
  it("is saved and in the history, and a second click gets the same answer", async () => {
    await turnOn();
    await run();
    expect(await run()).toMatchObject({ fresh: false });
    expect(asked).toBe(1);
    expect(await db.$count(reachChecks, eq(reachChecks.siteId, site.id))).toBe(1);
    const [log] = await db.select().from(activityLog).where(and(eq(activityLog.targetId, site.id), eq(activityLog.action, "monitoring.reach"))).orderBy(activityLog.createdAt);
    expect(log!.data).toEqual({ result: "No, it works: works from 2 of 2 places" });
    // It tells nobody.
    expect(await db.$count(events, eq(events.siteId, site.id))).toBe(0);
  });
  it("is for the team, not for clients", async () => {
    await run({}, (await ws.add("designer")).ctx);
    await expect(run({}, (await ws.add("client")).ctx)).rejects.toThrow();
    await expect(run({}, (await setupWorkspace()).owner.ctx)).rejects.toThrow("not found");
  });

  const down = async () => {
    await emitEvent(db, { workspaceId: ws.workspace.id, siteId: site.id, module: "monitoring", type: "monitoring.site_down", dedupeKey: `d:${site.id}`, payload: { check: "http", cause: "HTTP 502", since: new Date().toISOString() } });
    return (await run()).problem!.id;
  };
  const open = () => createTicket(ws.owner.ctx, { type: "technical", title: "The site doesn't open", siteId: site.id });

  it("ties a ticket to the open problem, so no second one is opened", async () => {
    const problem = await down();
    const t = await open();
    expect(await attachToProblem(ws.owner.ctx, t.number, problem)).toMatch("closes by itself");
    await syncAutoTickets(ws.workspace.id);
    expect(await db.$count(tickets, eq(tickets.workspaceId, ws.workspace.id))).toBe(1);
    await db.update(events).set({ resolvedAt: new Date() }).where(eq(events.id, problem));
    await syncAutoTickets(ws.workspace.id);
    expect((await getTicket(ws.owner.ctx, t.number)).status).toBe("done");
    await expect(attachToProblem(ws.owner.ctx, t.number, problem)).rejects.toThrow("over");
  });
  it("points at the ticket the problem has already", async () => {
    const problem = await down();
    await syncAutoTickets(ws.workspace.id);
    const t = await open();
    expect(await attachToProblem(ws.owner.ctx, t.number, problem)).toMatch(/Tied to ticket #\d+/);
    expect((await getTicket(ws.owner.ctx, t.number)).status).toBe("new");
  });
});
