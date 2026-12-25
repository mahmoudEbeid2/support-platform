import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { renderEvent } from "@/core/events/service";
import type { FetchOptions, FetchResult } from "@/core/http/safe-fetch";
import { sites } from "@/core/sites/schema";
import { runHourly } from "@/modules/monitoring/hourly/run";
import type { Certificate } from "@/modules/monitoring/hourly/ssl";
import type { HourlyDeps } from "@/modules/monitoring/hourly/types";
import { setupWorkspace } from "./helpers";

export const DAY = 86_400_000;
const HOME = "<html><head><title>Home</title></head><body>Hello</body></html>";
export type Reply = number | string | { status?: number; body?: string; headers?: Record<string, string>; url?: string };

/** A workspace with a fake internet, for the hourly job. */
export async function hourlyWorld() {
  const ws = await setupWorkspace();
  const world = {
    ws,
    owner: ws.owner.ctx,
    clock: new Date("2026-12-23T10:00:00Z"),
    /** By URL, without the query for a match on all of them. A function can count its calls. */
    pages: {} as Record<string, Reply | ((o: FetchOptions) => Reply)>,
    requests: [] as string[],
    a: ["1.1.1.1"] as string[] | (() => string[]) | Error,
    mx: ["10 mail.example.com"] as string[] | Error,
    cert: { validFrom: new Date("2026-06-01"), validTo: new Date("2027-12-01"), issuer: "Test CA", invalid: null } as Certificate | Error,
    later(days: number) {
      world.clock = new Date(world.clock.getTime() + days * DAY);
    },
    run: (siteId?: string) => runHourly({ workspaceId: ws.workspace.id, siteId, signal: new AbortController().signal }, deps),
    /** Events of one transaction have the same time, so their check decides. */
    events: () => db.select().from(events).where(eq(events.workspaceId, ws.workspace.id)).orderBy(asc(events.createdAt), sql`${events.payload}->>'check'`),
    types: async () => (await world.events()).map((e) => e.type.replace("monitoring.", "")),
    /** "type:check" or "type:kind" */
    alerts: async () => (await world.events()).map((e) => `${e.type.replace("monitoring.", "")}:${e.payload.check ?? e.payload.kind}`),
    rendered: async () => {
      const all = await db.select({ id: sites.id, name: sites.name, domain: sites.domain }).from(sites).where(eq(sites.workspaceId, ws.workspace.id));
      return (await world.events()).map((e) => renderEvent("monitoring", { ...e, site: all.find((s) => s.id === e.siteId) ?? null }, "Africa/Cairo"));
    },
  };
  const give = <T>(v: T | Error | (() => T)) => {
    if (v instanceof Error) throw v;
    return typeof v === "function" ? (v as () => T)() : v;
  };
  const deps: HourlyDeps = {
    confirmDelayMs: 0,
    now: () => world.clock,
    records: { a: async () => give(world.a), mx: async () => give(world.mx) },
    inspectTls: async () => give(world.cert),
    get: async (url, o = {}): Promise<FetchResult> => {
      world.requests.push(`${o.method ?? "GET"} ${url}`);
      const path = new URL(url).pathname;
      const found = world.pages[url] ?? world.pages[path + new URL(url).search] ?? world.pages[path] ?? (path === "/" ? HOME : 404);
      const r = typeof found === "function" ? found(o) : found;
      const reply = typeof r === "number" ? { status: r } : typeof r === "string" ? { body: r } : r;
      return { status: reply.status ?? 200, url: reply.url ?? url, headers: new Headers(reply.headers), body: o.method === "HEAD" ? "" : (reply.body ?? "") };
    },
  };
  return Object.assign(world, { deps });
}
