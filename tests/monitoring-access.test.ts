import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { saveClient } from "@/core/clients/service";
import { db } from "@/core/db/client";
import { ackEvent, listOpenEvents } from "@/core/events/inbox";
import { events } from "@/core/events/schema";
import { emitEvent } from "@/core/events/service";
import { runJobNow } from "@/core/jobs/service";
import { getSettings, updateModuleSettings } from "@/core/settings/service";
import { changedChecks } from "@/modules/monitoring/checks/changed";
import { fail, pass } from "@/modules/monitoring/checks/types";
import { monitoringDefaults } from "@/modules/monitoring/config";
import { siteCheckSettings } from "@/modules/monitoring/schema";
import { acceptPageSize, getSiteMonitoring, listMonitoring, resetSiteCheck, saveSiteChecks, type SiteChecksInput } from "@/modules/monitoring/service";
import { applyOutcome } from "@/modules/monitoring/state";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

type Ws = Awaited<ReturnType<typeof setupWorkspace>>;
type NewSite = Awaited<ReturnType<typeof addSite>>;
const input = (o: Partial<SiteChecksInput> = {}): SiteChecksInput => ({
  dns: { enabled: true }, http: { enabled: true }, wp_error: { enabled: true }, redirect: { enabled: true },
  must_contain: { enabled: true }, slow: { enabled: true }, page_size: { enabled: true },
  domain: { enabled: true }, dns_records: { enabled: true }, ssl: { enabled: true },
  sitemap: { enabled: true }, woo: { enabled: true }, noindex: { enabled: true }, contact: { enabled: true }, ...o,
});
const down = (site: NewSite) =>
  applyOutcome(site, { results: { http: fail("HTTP 500") }, active: new Set(["http"]), attempts: 3, now: new Date() });
const up = (site: NewSite) => applyOutcome(site, { results: { http: pass() }, active: new Set(["http"]), attempts: 1, now: new Date() });

let ws: Ws;
let mine: NewSite;
let other: NewSite;
let clientUser: Awaited<ReturnType<Ws["add"]>>["ctx"];
beforeAll(async () => {
  ws = await setupWorkspace();
  const owner = ws.owner.ctx;
  const client = await saveClient(owner, null, { name: unique("Client"), contactEmail: null, externalId: null });
  mine = await addSite(owner, `${unique("mine")}.com`, { clientId: client.id });
  other = await addSite(owner, `${unique("other")}.com`);
  clientUser = await reload((await ws.add("client", { clientId: client.id })).ctx);
  await down(mine);
  await down(other);
  await emitEvent(db, { workspaceId: ws.workspace.id, module: "monitoring", type: "monitoring.monitor_network_issue", dedupeKey: "net", payload: { since: new Date().toISOString() } });
});

describe("a Client user", () => {
  it("sees only their own sites and events", async () => {
    const { sites, counts } = await listMonitoring(clientUser);
    expect(sites.map((s) => s.id)).toEqual([mine.id]);
    expect(counts.down).toBe(1);
    const open = await listOpenEvents(clientUser, "monitoring");
    expect(open.map((e) => [e.siteId, e.canAck])).toEqual([[mine.id, false]]);
    expect((await getSiteMonitoring(clientUser, mine.id)).state?.status).toBe("down");
    await expect(getSiteMonitoring(clientUser, other.id)).rejects.toThrow("permission");
    expect(await listOpenEvents(clientUser, "monitoring", other.id)).toEqual([]);
  });

  it("can't acknowledge, change settings or run checks", async () => {
    const [event] = await listOpenEvents(clientUser, "monitoring");
    await expect(ackEvent(clientUser, event!.id)).rejects.toThrow("not found");
    await expect(saveSiteChecks(clientUser, mine.id, input())).rejects.toThrow("permission");
    await expect(acceptPageSize(clientUser, mine.id)).rejects.toThrow("permission");
    await expect(runJobNow(clientUser, "monitoring.uptime", mine.id, async () => "id")).rejects.toThrow("permission");
    await expect(updateModuleSettings(clientUser, "monitoring", monitoringDefaults)).rejects.toThrow("permission");
  });
});

describe("another workspace", () => {
  it("reaches nothing, even as Owner", async () => {
    const stranger = (await setupWorkspace()).owner.ctx;
    expect((await listMonitoring(stranger)).sites).toEqual([]);
    expect(await listOpenEvents(stranger, "monitoring")).toEqual([]);
    await expect(getSiteMonitoring(stranger, mine.id)).rejects.toThrow("not found");
    await expect(saveSiteChecks(stranger, mine.id, input())).rejects.toThrow("not found");
    const [event] = await listOpenEvents(ws.owner.ctx, "monitoring", mine.id);
    await expect(ackEvent(stranger, event!.id)).rejects.toThrow("not found");
  });
});

describe("the dashboard", () => {
  it("filters by status, client and assignee, problems first", async () => {
    const w = await setupWorkspace();
    const owner = w.owner.ctx;
    const dev = await w.add("developer");
    const client = await saveClient(owner, null, { name: unique("Client"), contactEmail: null, externalId: null });
    const good = await addSite(owner, `${unique("a")}.com`, { clientId: client.id });
    const bad = await addSite(owner, `${unique("b")}.com`, { access: [{ userId: dev.user.id }] });
    await up(good);
    await down(bad);
    const ids = async (f = {}) => (await listMonitoring(owner, f)).sites.map((s) => s.id);
    expect(await ids()).toEqual([bad.id, good.id]);
    expect(await ids({ status: "up" })).toEqual([good.id]);
    expect(await ids({ clientId: client.id })).toEqual([good.id]);
    expect(await ids({ userId: dev.user.id })).toEqual([bad.id]);
    expect((await listMonitoring(owner)).sites[0]!.problems).toMatchObject([{ check: "HTTP", cause: "HTTP 500" }]);
  });
});

describe("acknowledge", () => {
  it("keeps the event open, marks it and records who did it", async () => {
    const dev = (await ws.add("developer")).ctx;
    const before = await listOpenEvents(dev, "monitoring");
    expect(before).toHaveLength(3);
    const event = before.find((e) => e.siteId === other.id)!;
    await ackEvent(dev, event.id);
    await ackEvent(dev, event.id);
    const after = await listOpenEvents(dev, "monitoring");
    expect(after).toHaveLength(3);
    // Those that still need a person come first.
    expect(after.at(-1)).toMatchObject({ id: event.id, canAck: false, ackedBy: dev.email });
    expect((await db.select().from(events).where(eq(events.id, event.id)).orderBy(events.createdAt))[0]).toMatchObject({ ackedBy: dev.id });
    const log = await db.select().from(activityLog).where(eq(activityLog.targetId, event.id)).orderBy(activityLog.createdAt);
    expect(log).toHaveLength(1);
    await expect(ackEvent((await ws.add("designer")).ctx, before[0]!.id)).rejects.toThrow("not found");
  });
});

describe("settings", () => {
  it("saves the overrides of a site in a clean form", async () => {
    await saveSiteChecks(ws.owner.ctx, mine.id, input({
      slow: { enabled: false, config: { slowSeconds: "" } },
      http: { enabled: true, config: { timeoutSeconds: "20" } },
      redirect: { enabled: true, config: { allowedHosts: ["https://www.Other.com/x", "other.com"] } },
      must_contain: { enabled: true, config: { text: "  Hello  " } },
    }));
    const data = await getSiteMonitoring(ws.owner.ctx, mine.id);
    expect(data.checks.find((c) => c.key === "slow")?.enabled).toBe(false);
    expect(data.config).toMatchObject({ http: { timeoutSeconds: 20 }, redirect: { allowedHosts: ["other.com"] }, must_contain: { text: "Hello" }, slow: {} });
    await saveSiteChecks(ws.owner.ctx, mine.id, input());
    const rows = await db.select().from(siteCheckSettings).where(eq(siteCheckSettings.siteId, mine.id));
    expect(rows).toHaveLength(14);
    expect(rows.every((r) => r.enabled)).toBe(true);
    await expect(saveSiteChecks(ws.owner.ctx, mine.id, input({ http: { enabled: true, config: { timeoutSeconds: "500" } } }))).rejects.toThrow();
  });

  it("knows which checks are changed, and resets one of them", async () => {
    const owner = ws.owner.ctx;
    const changed = async () => {
      const d = await getSiteMonitoring(owner, mine.id);
      return changedChecks(d.switches, d.config, d.defaults);
    };
    await saveSiteChecks(owner, mine.id, input());
    expect(await changed()).toEqual([]);
    await saveSiteChecks(owner, mine.id, input({
      dns: { enabled: false },
      // The same as the default: not a change.
      http: { enabled: true, config: { timeoutSeconds: String(monitoringDefaults.timeoutSeconds) } },
      redirect: { enabled: true, config: { allowedHosts: ["other.com"] } },
      must_contain: { enabled: true, config: { text: "Hello" } },
      slow: { enabled: true, config: { slowSeconds: "9" } },
    }));
    expect(await changed()).toEqual(["dns", "redirect", "must_contain", "slow"]);
    await resetSiteCheck(owner, mine.id, "slow");
    expect(await changed()).toEqual(["dns", "redirect", "must_contain"]);
    expect((await getSiteMonitoring(owner, mine.id)).config).toMatchObject({ slow: {}, must_contain: { text: "Hello" } });
    await resetSiteCheck(owner, mine.id, "dns");
    expect(await changed()).toEqual(["redirect", "must_contain"]);
    await expect(resetSiteCheck(clientUser, mine.id, "redirect")).rejects.toThrow("permission");
    await saveSiteChecks(owner, mine.id, input());
  });

  it("saves the workspace defaults and refuses unsafe ones", async () => {
    const owner = ws.owner.ctx;
    await updateModuleSettings(owner, "monitoring", { ...monitoringDefaults, timeoutSeconds: "20" });
    expect(await getSettings(db, ws.workspace.id, "monitoring")).toEqual({ ...monitoringDefaults, timeoutSeconds: 20 });
    await expect(updateModuleSettings(owner, "monitoring", { ...monitoringDefaults, concurrency: 500 })).rejects.toThrow();
    await expect(updateModuleSettings(owner, "monitoring", { ...monitoringDefaults, controlUrls: [] })).rejects.toThrow();
  });

  it("accepts a new page size", async () => {
    const small = fail("smaller", "smaller", { metrics: { average: 1000, samples: 50, size: 100 } });
    const site = await addSite(ws.owner.ctx, `${unique("size")}.com`);
    await expect(acceptPageSize(ws.owner.ctx, site.id)).rejects.toThrow("no page size warning");
    await applyOutcome(site, { results: { http: pass(), page_size: small }, active: new Set(["http", "page_size"]), attempts: 1, now: new Date() });
    await acceptPageSize(ws.owner.ctx, site.id);
    const check = (await getSiteMonitoring(ws.owner.ctx, site.id)).checks.find((c) => c.key === "page_size");
    expect(check?.result?.metrics).toEqual({ average: 100, samples: 50, size: 100 });
  });
});
