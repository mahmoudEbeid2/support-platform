import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import type { NoindexSummary } from "./hourly/noindex";
import type { SitemapSummary } from "./hourly/sitemap";
import type { WooData, WooSummary } from "./hourly/woo";
import { baselines, incidents, snapshots } from "./schema";

/** Sitemap, products and visibility of one site. */
export async function getSiteContent(user: CurrentUser, siteId: string) {
  authorize(user, "monitoring.read", { siteId });
  const [site] = await db
    .select({ sitemapUrl: sites.sitemapUrl, hasWoocommerce: sites.hasWoocommerce })
    .from(sites)
    .where(and(eq(sites.id, siteId), siteScope(user)));
  if (!site) throw new UserError("Site not found.");
  const [seen, dates, [wooNow], [wooNormal], open] = await Promise.all([
    // The URL lists can be megabytes, so leave `data` out.
    db.select({ kind: snapshots.kind, summary: snapshots.summary, takenAt: snapshots.takenAt }).from(snapshots).where(eq(snapshots.siteId, siteId)),
    db.select({ kind: baselines.kind, setAt: baselines.setAt }).from(baselines).where(eq(baselines.siteId, siteId)),
    db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, "woo"))),
    db.select({ data: baselines.data }).from(baselines).where(and(eq(baselines.siteId, siteId), eq(baselines.kind, "woo"))),
    db
      .select({ kind: incidents.kind, cause: incidents.cause, startedAt: incidents.startedAt })
      .from(incidents)
      .where(and(eq(incidents.siteId, siteId), isNull(incidents.resolvedAt), inArray(incidents.kind, ["sitemap_broken", "sitemap_pages", "woo"]))),
  ]);
  const snapshot = <T>(kind: string) => {
    const row = seen.find((s) => s.kind === kind);
    return row ? { ...(row.summary as T), takenAt: row.takenAt } : null;
  };
  const setAt = (kind: string) => dates.find((d) => d.kind === kind)?.setAt ?? null;
  const current = (wooNow?.data ?? {}) as Partial<WooData>;
  const normal = (wooNormal?.data ?? {}) as Partial<WooData>;
  const ids = new Map([...(normal.categories ?? []), ...(current.categories ?? [])].map((c) => [c.id, c.name]));
  const woo = snapshot<WooSummary>("woo");
  return {
    sitemap: {
      url: site.sitemapUrl,
      seen: snapshot<SitemapSummary>("sitemap"),
      baselineAt: setAt("sitemap"),
      broken: open.find((i) => i.kind === "sitemap_broken")?.cause ?? null,
      changed: open.some((i) => i.kind === "sitemap_pages"),
      missingSince: open.find((i) => i.kind === "sitemap_pages")?.startedAt ?? null,
    },
    woo: site.hasWoocommerce ? {
      seen: woo,
      baselineAt: setAt("woo"),
      changed: open.some((i) => i.kind === "woo"),
      since: open.find((i) => i.kind === "woo")?.startedAt ?? null,
      normalTotal: normal.total ?? null,
      categories: [...ids]
        .map(([id, name]) => ({
          id, name,
          normal: normal.categories?.find((c) => c.id === id)?.count ?? null,
          now: current.categories?.find((c) => c.id === id)?.count ?? null,
          dropped: woo?.dropped.includes(id) ?? false,
        }))
        .sort((a, b) => Number(b.dropped) - Number(a.dropped) || a.name.localeCompare(b.name)),
    } : null,
    noindex: snapshot<NoindexSummary>("noindex"),
  };
}

/** The addresses in the sitemap, as we last saw them. */
export async function sitemapPages(user: CurrentUser, siteId: string): Promise<string[]> {
  if (!can(user, "monitoring.read", { siteId })) return [];
  const [row] = await db.select({ urls: sql<string[] | null>`${snapshots.data}->'urls'` }).from(snapshots).where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, "sitemap"), eq(snapshots.workspaceId, user.workspace.id)));
  return row?.urls ?? [];
}
