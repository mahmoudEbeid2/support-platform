import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import type { Fetcher } from "@/core/http/safe-fetch";
import { getSettings, updateModuleSettings } from "@/core/settings/service";
import { monitoringDefaults, type MonitoringSettings } from "@/modules/monitoring/config";
import { globalping } from "@/modules/monitoring/reach/globalping";
import { isItDown } from "@/modules/monitoring/reach/service";
import { replyText, type ReachResult } from "@/modules/monitoring/reach/words";
import { baselines, dnsSpread, incidents, reachChecks, siteCheckSettings } from "@/modules/monitoring/schema";
import { liveAsk, lookAround, namesOf, type Ask } from "@/modules/monitoring/spread/look";
import { MAX_RESOLVERS, parseResolvers, resolverLines, RESOLVERS, withoutRetired } from "@/modules/monitoring/spread/resolvers";
import { runSpread } from "@/modules/monitoring/spread/run";
import { acceptSpread, checkDnsNow, getWhere } from "@/modules/monitoring/spread/service";
import { spreadSummary, whereNote, whereRows } from "@/modules/monitoring/spread/words";
import { addSite, setupWorkspace } from "./helpers";

const OLD = "9.9.9.1", NEW = "9.9.9.2";
const HOUR = 3_600_000;
const four = [1, 2, 3, 4].map((n) => ({ name: `R${n}`, place: n < 3 ? "Turkey" : "Egypt", ip: `8.8.4.${n}` }));

/** A small world of DNS: what the domain's own servers say, and what each resolver says instead. */
const world = (o: { right: string[]; cname?: string[]; says?: Record<string, string[] | null>; own?: boolean }): Ask => async (server, name, type) => {
  if (server === null) {
    if (type === "NS") return o.own === false ? [] : ["ns1.host.test"];
    if (name === "ns1.host.test") return ["9.8.7.6"];
  }
  if (server !== null && server in (o.says ?? {})) {
    const said = o.says![server];
    if (said === null) throw new Error("ETIMEOUT");
    return type === "A" ? said! : [];
  }
  if (type === "CNAME") return o.cname ?? [];
  if (type === "MX") return ["10 mx.host.test"];
  if (type === "NS") return ["ns1.host.test"];
  return type === "A" ? o.right : [];
};
const site = { url: "https://one.example.com", registrableDomain: "one.example.com" };
const look = (ask: Ask, o = {}) => lookAround(site, { resolvers: four, baseline: [], fine: [], ...o }, ask);

describe("one look", () => {
  it("compares every resolver with the domain's own servers", async () => {
    const r = await look(world({ right: [NEW], says: { "8.8.4.1": [OLD], "8.8.4.2": null } }));
    expect(r.expected.map((e) => [e.host, e.a, e.from])).toEqual([["one.example.com", [NEW], "authoritative"], ["www.one.example.com", [NEW], "authoritative"]]);
    expect(r.rows.map((x) => x.state)).toEqual(["different", "none", "same", "same"]);
    expect(r.rows[0]!.answers[0]).toEqual({ host: "one.example.com", state: "different", got: [OLD] });
    expect(spreadSummary(r, new Date()).text).toBe(`1 of 3 still show the old address (${OLD})`);
    expect(spreadSummary(r, new Date()).hint).toContain("24–48 h");
    // Without a change it isn't "still".
    expect(spreadSummary(r, null).text).toBe(`1 of 3 show another address (${OLD})`);
    expect(spreadSummary(await look(world({ right: [NEW] })), null).text).toBe("Same everywhere");
  });
  it("counts one common address as the same, and answers marked as fine", async () => {
    const ask = world({ right: [NEW, "9.9.9.3"], says: { "8.8.4.1": ["9.9.9.3", "9.9.9.4"], "8.8.4.2": [OLD] } });
    expect((await look(ask)).rows.map((x) => x.state)).toEqual(["same", "different", "same", "same"]);
    expect((await look(ask, { fine: [OLD] })).rows.map((x) => x.state)).toEqual(["same", "same", "same", "same"]);
  });
  it("uses the baseline when the own servers are silent, and never a private one", async () => {
    const asked: (string | null)[] = [];
    const base = world({ right: [NEW] });
    const r = await look(async (s, n, t) => { asked.push(s); if (n === "ns1.host.test") return ["10.0.0.5"]; return base(s, n, t); }, { baseline: [OLD] });
    expect(asked).not.toContain("10.0.0.5");
    expect(r.expected[0]).toMatchObject({ a: [OLD], from: "baseline" });
    await expect(liveAsk()("127.0.0.1", "x.test", "A")).rejects.toThrow("private address");
    await expect(liveAsk()("169.254.169.254", "x.test", "A")).rejects.toThrow("private address");
  });
  it("compares names behind another network, and asks for MX and NS only on demand", async () => {
    const far = world({ right: [], cname: ["x.cdn.test"], says: { "8.8.4.1": ["7.7.7.7"], "8.8.4.2": [] } });
    const r = await look(far);
    expect(r.rows.map((x) => x.state)).toEqual(["same", "different", "same", "same"]);
    expect(r.more).toBeUndefined();
    const more = (await look(world({ right: [NEW], says: { "8.8.4.4": null } }), { more: true })).more!;
    expect(more.map((m) => [m.type, m.expected, m.rows.map((x) => x.state)])).toEqual([["MX", ["10 mx.host.test"], ["same", "same", "same", "none"]], ["NS", ["ns1.host.test"], ["same", "same", "same", "none"]]]);
  });
  it("knows the twin with www, and leaves other names alone", () => {
    expect(namesOf({ url: "https://www.a.com", registrableDomain: "a.com" })).toEqual(["www.a.com", "a.com"]);
    expect(namesOf({ url: "https://shop.a.com", registrableDomain: "a.com" })).toEqual(["shop.a.com"]);
  });
  it("puts DNS and opening together for each country", async () => {
    const dns = await look(world({ right: [NEW], says: { "8.8.4.3": [OLD] } }));
    const places = [{ name: "Egypt, Cairo", state: "down" as const, ms: null, ip: OLD, note: "Timed out" }, { name: "Germany, Falkenstein", state: "up" as const, ms: 120, ip: NEW, note: "HTTP 200" }];
    expect(whereRows(dns, places).map((r) => [r.place, r.dns.map((d) => d.state), r.opens?.state])).toEqual([["Turkey", ["same", "same"], undefined], ["Egypt", ["different", "same"], "down"], ["Germany", [], "up"]]);
    const note = whereNote({ dns: { result: dns, at: "2026-01-01T10:00:00Z", changedAt: null }, reach: { places, at: "2026-01-01T10:00:00Z" } }, "Rahma", (d) => d);
    expect(note).toContain(`- **Egypt**: DNS ✗ R3 (${OLD}, ${OLD}) · DNS ✓ R4 · opens ✗ (Timed out)`.replace(`${OLD}, ${OLD}`, OLD));
    expect(note).toContain("- **Germany**: opens ✓ 120 ms");
  });
});

describe("the list", () => {
  it("is read back as it was written", () => {
    expect(parseResolvers(resolverLines(RESOLVERS))).toEqual(RESOLVERS);
    expect(RESOLVERS.length).toBeLessThanOrEqual(MAX_RESOLVERS);
    // A saved list with one that stopped answering gets the one that took its place, once.
    const raya = { place: "Egypt", name: "Raya", ip: "62.240.110.197" };
    const egypt = RESOLVERS.find((r) => r.place === "Egypt")!;
    expect(withoutRetired([raya, RESOLVERS[0]!])).toEqual([egypt, RESOLVERS[0]]);
    expect(withoutRetired([raya, egypt])).toEqual([egypt]);
    expect(withoutRetired(RESOLVERS)).toEqual(RESOLVERS);
    expect([...new Set(RESOLVERS.map((r) => r.place))]).toEqual(["Worldwide", "Turkey", "Malaysia", "Egypt", "Germany", "USA"]);
  });
});

describe("following a change", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let id: string;
  const start = new Date("2026-03-01T10:00:00Z");
  const at = (hours: number) => new Date(start.getTime() + hours * HOUR);
  const run = (ask: Ask, hours: number, siteId?: string) => runSpread({ workspaceId: ws.workspace.id, siteId, signal: new AbortController().signal } as Parameters<typeof runSpread>[0], ask, () => at(hours));
  const row = async () => (await db.select().from(dnsSpread).where(eq(dnsSpread.siteId, id)))[0]!;
  const open = async () => (await db.select().from(incidents).where(and(eq(incidents.siteId, id), eq(incidents.kind, "dns_spread")))).filter((i) => !i.resolvedAt);
  const reached = () => db.select().from(events).where(and(eq(events.siteId, id), eq(events.type, "monitoring.dns_reached"))).orderBy(events.createdAt);
  beforeEach(async () => {
    ws = await setupWorkspace();
    id = (await addSite(ws.owner.ctx, "one.example.com")).id;
    await updateModuleSettings(ws.owner.ctx, "monitoring", { ...monitoringDefaults, dnsResolvers: four });
  });
  const before = world({ right: [OLD] }), after = world({ right: [NEW] });
  const partly = world({ right: [NEW], says: { "8.8.4.1": [OLD] } });

  it("looks once a day, every hour after a change, and stops when it is everywhere", async () => {
    expect((await run(before, 0)).processed).toBe(1);
    expect((await run(before, 1)).processed).toBe(0);
    expect((await run(partly, 24)).processed).toBe(1);
    expect(await row()).toMatchObject({ changedAt: at(24), trackUntil: at(72) });
    expect((await run(partly, 25)).processed).toBe(1);
    expect(await open()).toHaveLength(0);
    expect((await run(after, 26)).processed).toBe(1);
    expect(await row()).toMatchObject({ changedAt: null, trackUntil: null });
    expect(await reached()).toMatchObject([{ payload: { host: "one.example.com", now: [NEW], places: 4 } }]);
    expect((await run(after, 27)).processed).toBe(0);
  });
  it("warns only after 48 hours, and says so when it is over", async () => {
    await run(before, 0);
    await run(partly, 24);
    await run(partly, 71);
    expect(await open()).toHaveLength(0);
    await run(partly, 72);
    expect(await open()).toMatchObject([{ cause: `1 of 4 public DNS servers show another address: ${OLD}` }]);
    // The hourly hunt is over. The daily look goes on.
    expect((await run(partly, 73)).processed).toBe(0);
    await run(after, 96);
    expect(await open()).toHaveLength(0);
    expect(await reached()).toHaveLength(1);
  });
  it("sees a change early when the hourly check did, and is off with the DNS check", async () => {
    await run(before, 0);
    const { saveSnapshot } = await import("@/modules/monitoring/problems");
    await db.transaction((tx) => saveSnapshot(tx, { id, workspaceId: ws.workspace.id }, "dns", at(2), { data: { host: "one.example.com", a: [NEW] } }));
    expect((await run(partly, 2)).processed).toBe(1);
    await db.insert(siteCheckSettings).values({ workspaceId: ws.workspace.id, siteId: id, check: "dns_records", enabled: false });
    expect((await run(partly, 60)).processed).toBe(0);
  });
  it("warns when most say something else, until someone says it is fine", async () => {
    const most = world({ right: [NEW], says: { "8.8.4.1": [OLD], "8.8.4.2": [OLD], "8.8.4.3": [OLD] } });
    await db.insert(baselines).values({ workspaceId: ws.workspace.id, siteId: id, kind: "dns", data: { host: "one.example.com", a: [NEW] } });
    await run(most, 0);
    expect(await open()).toHaveLength(1);
    const { ctx } = await ws.add("designer");
    await expect(acceptSpread(ctx, id, most)).rejects.toThrow();
    await acceptSpread(ws.owner.ctx, id, most);
    expect(await open()).toHaveLength(0);
    expect((await row()).fine).toEqual([OLD]);
    await expect(acceptSpread(ws.owner.ctx, id, most)).rejects.toThrow("the same");
  });
  it("stays quiet when nobody answers", async () => {
    await run(world({ right: [NEW], says: Object.fromEntries(four.map((r) => [r.ip, null])) }), 0);
    expect(await open()).toHaveLength(0);
    expect(spreadSummary((await row()).result, null).text).toBe("No DNS server answered us");
  });
  it("is checked by hand, and shown to whoever sees the site", async () => {
    const ask = vi.fn(after);
    await checkDnsNow(ws.owner.ctx, id, false, ask);
    const n = ask.mock.calls.length;
    await checkDnsNow(ws.owner.ctx, id, false, ask);
    expect(ask).toHaveBeenCalledTimes(n);
    expect(await getWhere(ws.owner.ctx, id)).toMatchObject({ dns: { changedAt: null }, reach: null, external: false });
    const other = await setupWorkspace();
    await expect(checkDnsNow(other.owner.ctx, id, false, ask)).rejects.toThrow("Site not found");
  });
});

describe("Globalping", () => {
  const signal = new AbortController().signal;
  const reply = (status: number, body: unknown) => ({ status, url: "", headers: new Headers(), body: JSON.stringify(body) });
  const probe = (country: string, city: string, result: object) => ({ probe: { country, city }, result });
  const done = { status: "finished", results: [
    probe("EG", "Cairo", { status: "finished", resolvedAddress: NEW, statusCode: 200, timings: { total: 230 }, tls: { authorized: true } }),
    probe("TR", "Istanbul", { status: "failed", rawOutput: "connect ETIMEDOUT\nmore", timings: {} }),
    probe("DE", "Berlin", { status: "finished", resolvedAddress: NEW, statusCode: 200, timings: { total: 90 }, tls: { authorized: false, error: "CERT_HAS_EXPIRED" } }),
    probe("SG", "Singapore", { status: "offline" }),
  ] };
  it("asks eight countries and reads every kind of answer", async () => {
    const calls: Parameters<Fetcher>[] = [];
    let n = 0;
    const get: Fetcher = async (...a) => { calls.push(a); return a[1]?.method === "POST" ? reply(202, { id: "abc" }) : reply(200, ++n < 2 ? { status: "in-progress", results: [] } : done); };
    const places = await globalping("tok").check("https://one.example.com/a?b=1", { get, signal, waitMs: 0 });
    expect(JSON.parse(calls[0]![1]!.body!)).toMatchObject({ type: "http", target: "one.example.com", locations: expect.objectContaining({ length: 8 }), measurementOptions: { protocol: "HTTPS", request: { path: "/a", query: "b=1" } } });
    expect(calls[0]![1]!.headers).toMatchObject({ authorization: "Bearer tok" });
    expect(places!.map((p) => [p.name, p.state, p.ms, p.ip, p.tls, p.note])).toEqual([
      ["Egypt, Cairo", "up", 230, NEW, true, "HTTP 200"],
      ["Germany, Berlin", "down", 90, NEW, false, "The certificate isn't valid there (CERT_HAS_EXPIRED)"],
      ["Singapore, Singapore", "unknown", null, null, null, "No answer from this place"],
      ["Turkey, Istanbul", "down", null, null, null, "connect ETIMEDOUT"],
    ]);
  });
  it("is null when it fails in any way", async () => {
    const run = (get: Fetcher) => globalping("").check("https://one.example.com", { get, signal, waitMs: 0 });
    expect(await run(async () => { throw new Error("no route"); })).toBeNull();
    expect(await run(async () => reply(429, {}))).toBeNull();
    expect(await run(async () => reply(202, { id: "../x" }))).toBeNull();
    expect(await run(async (_, o) => (o?.method === "POST" ? reply(202, { id: "a" }) : reply(500, {})))).toBeNull();
  });
  it("is off until it is turned on, then kept for 5 minutes and limited", async () => {
    const ws = await setupWorkspace();
    const s = await addSite(ws.owner.ctx, "one.example.com");
    let asked = 0;
    const deps = { retryMs: 0, resolve: async () => [NEW], get: (async (url: string) => ({ status: 200, url, headers: new Headers(), body: "<html><body>Hello</body></html>" })) as Fetcher, provider: { name: "t", check: async () => { asked++; return [{ name: "Egypt, Cairo", state: "up" as const, ms: 1, ip: NEW, note: "" }]; } } };
    const older = (minutes: number) => db.update(reachChecks).set({ at: new Date(Date.now() - minutes * 60_000) }).where(eq(reachChecks.siteId, s.id));
    expect((await isItDown(ws.owner.ctx, s.id, {}, deps)).result.external.state).toBe("off");
    expect(asked).toBe(0);
    await updateModuleSettings(ws.owner.ctx, "monitoring", { ...(await getSettings<MonitoringSettings>(db, ws.workspace.id, "monitoring")), externalCheck: true });
    await older(1);
    expect((await isItDown(ws.owner.ctx, s.id, {}, deps)).result.external.state).toBe("done");
    await older(2);
    expect((await isItDown(ws.owner.ctx, s.id, {}, deps)).result.external.places).toHaveLength(1);
    expect(asked).toBe(1);
    await older(6);
    await isItDown(ws.owner.ctx, s.id, {}, deps);
    expect(asked).toBe(2);
    const [last] = await db.select().from(reachChecks).where(eq(reachChecks.siteId, s.id)).limit(1);
    await db.insert(reachChecks).values(Array.from({ length: 30 }, () => ({ workspaceId: ws.workspace.id, siteId: s.id, verdict: "up" as const, result: last!.result, asked: true, at: new Date(Date.now() - 10 * 60_000) })));
    await older(10);
    expect((await isItDown(ws.owner.ctx, s.id, {}, deps)).result.external.state).toBe("limited");
    expect(asked).toBe(2);
  });
});

it("explains a change on its way instead of a site that is down", () => {
  const r: ReachResult = { verdict: "partly", host: "one.example.com", ours: { state: "up", note: "", ms: 1 }, external: { state: "off", places: [] }, ips: [NEW] };
  for (const lang of ["ar", "en", "tr"] as const) {
    const text = replyText(lang, r, true);
    for (const part of ["DNS", "ipconfig /flushdns", "48", NEW]) expect(text, lang).toContain(part);
  }
});
