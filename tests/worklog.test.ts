import { and, asc, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { roles } from "@/core/permissions/schema";
import { updateModuleSettings, updateWorkspaceSettings } from "@/core/settings/service";
import { siteAccess, sites } from "@/core/sites/schema";
import { workspaceModules } from "@/core/workspaces/schema";
import { localDay } from "@/core/validation";
import { listProblems, openProblems } from "@/modules/monitoring/open-problems";
import { TICKET_TYPES } from "@/modules/tickets/constants";
import { createTicket, updateTicket } from "@/modules/tickets/service";
import { workCsv } from "@/modules/worklog/csv";
import { workLogEntries } from "@/modules/worklog/schema";
import { deleteWork, getWorkSummary, lastWorkBySite, listWork, logWork, saveSiteReminders, syncAllReminders, updateWork, workOfTicket } from "@/modules/worklog/service";
import { ago, lastWorkedOn, minutesText, monthsBetween } from "@/modules/worklog/words";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const day = (daysAgo: number) => localDay(new Date(Date.now() - daysAgo * 86_400_000), "Africa/Cairo");
const work = (extra = {}) => ({ type: "design" as const, title: "New homepage", doneAt: day(1), ...extra });

async function setup() {
  const ws = await setupWorkspace();
  await db.update(roles).set({ siteScope: "assigned" }).where(eq(roles.id, (await ws.role("designer")).id));
  const owner = ws.owner.ctx;
  const site = await addSite(owner, `${unique("work")}.com`);
  const on = async (key: "designer" | "developer" | "client") => {
    const { ctx } = await ws.add(key);
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: site.id, userId: ctx.id });
    return reload(ctx);
  };
  const open = async () => (await db.select().from(events).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.module, "worklog"), isNull(events.resolvedAt))).orderBy(asc(events.type)));
  return { ws, workspaceId: ws.workspace.id, owner, site, on, open };
}

describe("from tickets", () => {
  it("a finished ticket becomes an entry, with its kind of work", async () => {
    const { owner, site } = await setup();
    for (const type of TICKET_TYPES) {
      const t = await createTicket(owner, { siteId: site.id, type, title: `A ${type} ticket` });
      expect(await workOfTicket(owner, t.id)).toBeNull();
      await updateTicket(owner, t.number, { status: "done" });
      expect(await workOfTicket(owner, t.id)).toMatchObject({ type: type === "domain" ? "technical" : type, title: `A ${type} ticket`, ticketNumber: t.number, doneAt: day(0), canEdit: true });
    }
    expect(await listWork(owner, site.id)).toHaveLength(5);
  });

  it("stays when the ticket is opened again, and keeps what was added", async () => {
    const { owner, site, workspaceId } = await setup();
    const t = await createTicket(owner, { siteId: site.id, type: "design", title: "Banner" });
    await updateTicket(owner, t.number, { status: "done" });
    const entry = (await workOfTicket(owner, t.id))!;
    await updateWork(owner, entry.id, { type: "design", title: "Big banner", doneAt: day(3), durationMinutes: "90", links: [{ label: "Figma", url: "https://figma.com/x" }] });
    await updateTicket(owner, t.number, { status: "in_progress" });
    expect(await workOfTicket(owner, t.id)).toMatchObject({ title: "Big banner", durationMinutes: 90 });
    await updateTicket(owner, t.number, { status: "done" });
    expect(await listWork(owner, site.id)).toMatchObject([{ id: entry.id, title: "Big banner", durationMinutes: 90, links: [{ label: "Figma" }], doneAt: day(0) }]);
    const log = await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, workspaceId), eq(activityLog.targetType, "worklog"))).orderBy(asc(activityLog.createdAt));
    expect(log.map((l) => l.action)).toEqual(["worklog.create", "worklog.update"]);
  });

  it("not without a site, and not while the module is off", async () => {
    const { owner, site, workspaceId } = await setup();
    const general = await createTicket(owner, { type: "other", title: "General" });
    await updateTicket(owner, general.number, { status: "done" });
    await db.update(workspaceModules).set({ enabled: false }).where(and(eq(workspaceModules.workspaceId, workspaceId), eq(workspaceModules.module, "worklog")));
    const t = await createTicket(owner, { siteId: site.id, type: "design", title: "T" });
    await updateTicket(owner, t.number, { status: "done" });
    expect(await db.select().from(workLogEntries).where(eq(workLogEntries.workspaceId, workspaceId))).toEqual([]);
  });
});

it("people change their own entries, and managers all of them", async () => {
  const { ws, owner, site, on } = await setup();
  const [designer, other, developer, client] = [await on("designer"), await on("designer"), await on("developer"), await on("client")];
  await logWork(designer, site.id, work());
  const [entry] = await listWork(designer, site.id);
  expect(entry).toMatchObject({ canEdit: true, author: designer.email });
  expect((await listWork(other, site.id))[0]!.canEdit).toBe(false);
  await expect(updateWork(other, entry!.id, work())).rejects.toThrow("Only the person");
  await expect(deleteWork(other, entry!.id)).rejects.toThrow("Only the person");
  await updateWork(designer, entry!.id, work({ title: "Homepage" }));
  await updateWork(developer, entry!.id, work({ title: "The homepage" }));
  await expect(logWork(client, site.id, work())).rejects.toThrow("permission");
  await expect(listWork(client, site.id)).rejects.toThrow("permission");
  await expect(updateWork((await setupWorkspace()).owner.ctx, entry!.id, work())).rejects.toThrow("not found");

  const hidden = await addSite(owner, `${unique("hidden")}.com`);
  await logWork(owner, hidden.id, work());
  await expect(listWork(designer, hidden.id)).rejects.toThrow("permission");
  await expect(logWork(designer, hidden.id, work())).rejects.toThrow("permission");
  expect(Object.keys(await lastWorkBySite(designer))).toEqual([site.id]);
  expect(Object.keys(await lastWorkBySite((await ws.add("developer")).ctx))).toHaveLength(2);

  await deleteWork(designer, entry!.id);
  expect(await listWork(owner, site.id)).toEqual([]);
});

it("refuses the future and links that aren't web addresses", async () => {
  const { owner, site } = await setup();
  await expect(logWork(owner, site.id, work({ doneAt: day(-2) }))).rejects.toThrow("future");
  await expect(logWork(owner, site.id, work({ links: [{ label: "x", url: "javascript:alert(1)" }] }))).rejects.toThrow();
  await expect(logWork(owner, site.id, work({ durationMinutes: "-5" }))).rejects.toThrow();
});

describe("reminders", () => {
  it("are off by default", async () => {
    const { workspaceId, site, open } = await setup();
    await db.update(sites).set({ createdAt: new Date(0) }).where(eq(sites.id, site.id));
    await syncAllReminders(workspaceId);
    expect(await open()).toEqual([]);
  });

  it("warn once, show with the other problems, and end with new work", async () => {
    const { owner, workspaceId, site, open } = await setup();
    await updateWorkspaceSettings(owner, { name: "Test", timezone: "UTC", settings: { alertEmails: [], telegramChatId: "-100123" } } as never);
    await db.update(sites).set({ createdAt: new Date(Date.now() - 200 * 86_400_000) }).where(eq(sites.id, site.id));
    await updateModuleSettings(owner, "worklog", { designMonths: "3", technicalMonths: "12" });
    await syncAllReminders(workspaceId);
    await syncAllReminders(workspaceId);
    expect(await open()).toMatchObject([{ type: "worklog.design_overdue", severity: "warning", siteId: site.id }]);
    expect((await db.select().from(notifications).where(eq(notifications.workspaceId, workspaceId))).map((n) => n.channel)).toEqual(["email"]);
    const now = new Date();
    const problems = openProblems(owner, await listProblems(owner, now), now, () => null);
    expect(JSON.stringify(problems)).toContain("No design update for 3 months");

    // Old work doesn't count, new work does.
    await logWork(owner, site.id, work({ doneAt: day(120) }));
    expect(await open()).toMatchObject([{ payload: { last: day(120) } }]);
    expect((await getWorkSummary(owner, site.id)).last).toMatchObject([{ type: "design", old: true }]);
    await logWork(owner, site.id, work());
    expect(await open()).toEqual([]);
    expect((await getWorkSummary(owner, site.id)).last).toMatchObject([{ type: "design", old: false, doneAt: day(1) }]);
  });

  it("each site can have its own, or none", async () => {
    const { owner, workspaceId, site, open, on } = await setup();
    await db.update(sites).set({ createdAt: new Date(Date.now() - 200 * 86_400_000) }).where(eq(sites.id, site.id));
    await updateModuleSettings(owner, "worklog", { designMonths: "3", technicalMonths: "0" });
    await syncAllReminders(workspaceId);
    expect(await open()).toHaveLength(1);
    await saveSiteReminders(owner, site.id, { designMonths: "0", technicalMonths: "6" });
    expect((await open()).map((e) => e.type)).toEqual(["worklog.technical_overdue"]);
    await saveSiteReminders(owner, site.id, { designMonths: "", technicalMonths: "" });
    expect((await open()).map((e) => e.type)).toEqual(["worklog.design_overdue"]);
    await expect(saveSiteReminders(await on("designer"), site.id, { designMonths: "1", technicalMonths: "1" })).rejects.toThrow("permission");
  });
});

it("says when a site was last worked on", () => {
  const today = "2026-12-24";
  expect(["2026-12-24", "2026-12-23", "2026-12-14", "2026-12-10", "2026-10-24", "2026-09-24", "2024-10-01"].map((d) => ago(d, today)))
    .toEqual(["today", "yesterday", "10 days ago", "2 weeks ago", "2 months ago", "3 months ago", "2 years ago"]);
  expect(monthsBetween("2026-09-30", "2026-12-29")).toBe(2);
  expect(lastWorkedOn([{ type: "design", doneAt: "2026-09-24" }, { type: "technical", doneAt: "2026-12-10" }], today)).toBe("Technical update 2 weeks ago · design is 3 months old");
  expect(lastWorkedOn([{ type: "seo", doneAt: "2026-12-24" }], today)).toBe("SEO update today");
  expect(lastWorkedOn([], today)).toBe("Nothing is logged yet");
  expect([45, 60, 90].map(minutesText)).toEqual(["45 min", "1 h", "1 h 30 min"]);
});

it("the export can be opened in Excel, and no cell in it can run", async () => {
  const { owner, site } = await setup();
  await logWork(owner, site.id, work({ title: "=HYPERLINK(\"x\")", description: "a, \"b\"", durationMinutes: "30", doneAt: day(5), links: [{ label: "", url: "https://a.com/" }] }));
  await logWork(owner, site.id, work({ title: "تصميم", doneAt: day(2) }));
  const csv = workCsv(await listWork(owner, site.id, { from: day(6), to: day(0) })).split("\r\n");
  expect(csv[0]).toBe("\uFEFFDate,Type,Title,Details,Done by,Minutes,Ticket,Links");
  expect(csv[1]).toBe(`${day(5)},Design,"'=HYPERLINK(""x"")","a, ""b""",${owner.email},30,,https://a.com/`);
  expect(csv[2]).toContain("تصميم");
  expect(await listWork(owner, site.id, { from: day(3), to: day(0) })).toHaveLength(1);
});
