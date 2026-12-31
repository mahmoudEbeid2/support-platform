import { desc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { emitEvent, renderEvent } from "@/core/events/service";
import { CHECK_KEYS, CHECKS, KIND_LABELS } from "@/modules/monitoring/checks/meta";
import { monitoringDefaults } from "@/modules/monitoring/config";
import { getDashboard } from "@/modules/monitoring/dashboard";
import { healthScore } from "@/modules/monitoring/health";
import { syncProblem } from "@/modules/monitoring/problems";
import { incidents } from "@/modules/monitoring/schema";
import { alertType, eventSeverity, SEVERITY, severityOf } from "@/modules/monitoring/severity";
import { siteLook } from "@/modules/monitoring/site-status";
import { getSiteSummary } from "@/modules/monitoring/site-summary";
import { getSitesList } from "@/modules/monitoring/sites-list";
import { applyOutcome } from "@/modules/monitoring/state";
import { fail } from "@/modules/monitoring/checks/types";
import { STATUSES } from "@/ui/status";
import { addSite, setupWorkspace, unique } from "./helpers";

const DAY = 86_400_000;

describe("the severity map", () => {
  it("knows every check and every kind of problem", () => {
    for (const kind of [...CHECK_KEYS, ...Object.keys(KIND_LABELS)]) expect(SEVERITY).toHaveProperty(kind);
    for (const key of CHECK_KEYS) if (CHECKS[key].down) expect(severityOf(key)).toBe("critical");
    expect(severityOf("expiry_renewal:123")).toBe("critical");
  });

  it("follows an expiry date to today", () => {
    const now = new Date("2026-12-24T10:00:00Z");
    const soon = (days: number) => eventSeverity({ type: "monitoring.expiry_soon", payload: { expiresAt: new Date(now.getTime() + days * DAY).toISOString() } }, now);
    expect([soon(30), soon(8), soon(7), soon(-1)]).toEqual(["warning", "warning", "critical", "critical"]);
  });

  it("gives a reminder the severity of its worst problem", () => {
    const reminder = (...checks: string[]) => eventSeverity({ type: "monitoring.reminder", payload: { status: "up", incidents: checks.map((check) => ({ check })) } });
    expect([reminder("dns_mx"), reminder("dns_mx", "noindex")]).toEqual(["warning", "critical"]);
  });
});

describe("siteLook", () => {
  const p = (kind: string, tone: "bad" | "warn", short: string, group: "down" | "other" = "other") => ({ kind, tone, short, group, cause: "Server error (HTTP 500)" });
  const [down, hidden, mail, slow] = [p("http", "bad", "Site down", "down"), p("noindex", "bad", "Hidden from Google"), p("dns_mx", "warn", "Email records changed"), p("slow", "warn", "Loads slowly")];
  it("is never milder than the worst open problem", () => {
    expect(siteLook("live", "up", [])).toMatchObject({ status: "up", reason: null });
    expect(siteLook("live", "up", [slow])).toMatchObject({ status: "warning", onlySlow: true, reason: null });
    expect(siteLook("live", "up", [mail, slow])).toMatchObject({ status: "warning", onlySlow: false, reason: "Email records changed, and 1 more problem" });
    expect(siteLook("live", "up", [mail, hidden])).toMatchObject({ status: "critical", label: "Hidden from Google", reason: "And 1 more problem" });
    expect(siteLook("live", "blocked", [hidden])).toMatchObject({ status: "critical", label: "Hidden from Google", reason: null });
    expect(siteLook("live", "down", [mail, down])).toMatchObject({ status: "down", label: null, reason: "Server error (HTTP 500), and 1 more problem" });
    expect(siteLook("live", "blocked", [down])).toMatchObject({ status: "down" });
    expect(siteLook("paused", "up", [hidden])).toMatchObject({ status: "paused" });
  });
});

describe("one severity everywhere", () => {
  const now = new Date();
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  beforeAll(async () => {
    ws = await setupWorkspace();
  });

  /** Everything that shows this one problem. */
  async function seen(site: Awaited<ReturnType<typeof addSite>>) {
    const owner = ws.owner.ctx;
    const [alert] = await db.select().from(events).where(eq(events.siteId, site.id)).orderBy(desc(events.createdAt));
    const [{ sites }, page, dashboard] = await Promise.all([getSitesList(owner, now), getSiteSummary(owner, site.id, now), getDashboard(owner, now)]);
    const row = sites.find((s) => s.id === site.id)!;
    const cards = dashboard.problems.open.filter((p) => p.site?.id === site.id);
    expect(cards).toHaveLength(1);
    expect(page!.problems).toHaveLength(1);
    expect([page!.status, page!.label]).toEqual([row.status, row.label]);
    return {
      row, card: cards[0]!,
      tones: {
        alert: alert!.severity === "critical" ? "bad" : "warn",
        icon: renderEvent("monitoring", { ...alert!, site }, "UTC").title.startsWith("🔴") ? "bad" : "warn",
        badge: STATUSES[row.status === "up" ? "working" : row.status].tone,
        card: cards[0]!.tone,
        onSite: page!.problems[0]!.tone,
        score: healthScore(page!.problems, monitoringDefaults).score === 100 - monitoringDefaults.scoreCritical ? "bad" : "warn",
      },
    };
  }
  const all = (tone: string) => ({ alert: tone, icon: tone, badge: tone, card: tone, onSite: tone, score: tone });

  const checks = Object.keys(SEVERITY).filter((k) => k in KIND_LABELS && !k.startsWith("expiry_"));
  it.each([...checks, "sitemap_pages_many"])("%s", async (key) => {
    const many = key.endsWith("_many");
    const kind = key.replace("_many", "");
    const site = await addSite(ws.owner.ctx, `${unique("sev")}.com`);
    await db.transaction((tx) => syncProblem(tx, { id: site.id, workspaceId: ws.workspace.id }, kind, { cause: "something", many }, now));
    const { tones, row, card } = await seen(site);
    expect(tones).toEqual(all(SEVERITY[key as keyof typeof SEVERITY] === "critical" ? "bad" : "warn"));
    // The words are the same too: on the badge when critical, under it when not.
    expect(tones.badge === "bad" ? row.label : row.reason).toBe(card.short);
  });

  it("shows a site that is hidden from Google in red, by name", async () => {
    const site = await addSite(ws.owner.ctx, `${unique("hidden")}.com`);
    await db.transaction((tx) => syncProblem(tx, { id: site.id, workspaceId: ws.workspace.id }, "noindex", { cause: "the site is hidden from Google" }, now));
    const { tones, row } = await seen(site);
    expect(tones).toEqual(all("bad"));
    expect(row).toMatchObject({ status: "critical", label: "Hidden from Google", reason: null });
  });

  it("a site that is down", async () => {
    const site = await addSite(ws.owner.ctx, `${unique("down")}.com`);
    await applyOutcome(site, { results: { http: fail("HTTP 500", "server error (HTTP 500)") }, active: new Set(["http"]), attempts: 3, now });
    const { tones, row } = await seen(site);
    expect(tones).toEqual(all("bad"));
    expect(row).toMatchObject({ status: "down", reason: "Server error (HTTP 500)" });
  });

  it.each([["soon", 20, "warn"], ["urgent", 5, "bad"]])("a domain that expires %s", async (type, days, tone) => {
    const site = await addSite(ws.owner.ctx, `${unique("exp")}.com`);
    await emitEvent(db, {
      workspaceId: ws.workspace.id, siteId: site.id, module: "monitoring", type: `monitoring.expiry_${type}`, dedupeKey: site.id,
      payload: { kind: "domain", id: site.domain, name: site.domain, daysLeft: days, expiresAt: new Date(now.getTime() + days * DAY - 1000).toISOString() },
    });
    expect((await seen(site)).tones).toEqual(all(tone));
  });

  it("keeps the severity of many missing pages in the daily reminder", async () => {
    const site = await addSite(ws.owner.ctx, `${unique("rem")}.com`);
    const yesterday = new Date(now.getTime() - DAY - 1000);
    await db.transaction((tx) => syncProblem(tx, { id: site.id, workspaceId: ws.workspace.id }, "sitemap_pages", { cause: "many pages disappeared", many: true }, yesterday));
    expect(await db.select().from(incidents).where(eq(incidents.siteId, site.id))).toHaveLength(1);
    await applyOutcome(site, { results: {}, active: new Set(), attempts: 1, now });
    const sent = await db.select().from(events).where(eq(events.siteId, site.id)).orderBy(events.createdAt);
    expect(sent.map((e) => [e.type, e.severity]).sort()).toEqual([[alertType("critical"), "critical"], ["monitoring.reminder", "critical"]]);
  });
});
