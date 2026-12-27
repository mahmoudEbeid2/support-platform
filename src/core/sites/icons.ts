import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import { inPageThread } from "@/core/html/page-thread";
import { readOr } from "@/core/html/unreadable";
import { safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import type { iconUrls } from "./icon-urls";
import { siteIcons, sites } from "./schema";

const DAY = 86_400_000;
export const MAX_ICON_BYTES = 256 * 1024;

/** What the file really is. The site's own content type can say anything, and we send this file from our own address. */
export function imageType(b: Buffer): string | null {
  const ascii = (from: number, to: number) => b.toString("latin1", from, to);
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (b.length > 6 && b.readUInt32BE(0) === 0x00000100) return "image/x-icon";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  if (ascii(0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (/^\uFEFF?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(b.toString("utf8", 0, 2000))) return "image/svg+xml";
  return null;
}

const readIconUrls = inPageThread<typeof iconUrls>("iconUrls");

async function download(url: string, get: Fetcher) {
  // One byte more than fits, to notice a file that is cut.
  const res = await get(url, { binary: true, maxBytes: MAX_ICON_BYTES + 1, timeoutMs: 10_000 }).catch(() => null);
  if (res?.status !== 200 || !res.bytes?.length || res.bytes.length > MAX_ICON_BYTES) return null;
  const type = imageType(res.bytes);
  return type && { data: res.bytes, type };
}

export async function findIcon(html: string, pageUrl: string, get: Fetcher) {
  // The usual place needs no page.
  for (const url of await readOr(readIconUrls(html, pageUrl), [new URL("/favicon.ico", pageUrl).href])) {
    const icon = await download(url, get);
    if (icon) return { ...icon, url };
  }
  return null;
}

type IconSite = { id: string; workspaceId: string; url: string };
type Page = { url: string; body: string };

/** Looks for the icon of a site and keeps it here. One that is not found now doesn't remove the one we have. */
export async function refreshIcon(site: IconSite, o: { get?: Fetcher; home?: () => Promise<Page | null>; now?: Date } = {}) {
  const get = o.get ?? safeFetch;
  const home = o.home ?? (() => get(site.url).catch(() => null));
  const page = await home();
  const icon = await findIcon(page?.body ?? "", page?.url ?? site.url, get);
  const checked = { workspaceId: site.workspaceId, siteUrl: site.url, checkedAt: o.now ?? new Date() };
  const [old] = await db.select({ siteUrl: siteIcons.siteUrl }).from(siteIcons).where(eq(siteIcons.siteId, site.id));
  const values = icon
    ? { ...checked, data: icon.data, contentType: icon.type, sourceUrl: icon.url, version: createHash("sha256").update(icon.data).digest("hex").slice(0, 16) }
    // Another address is another site.
    : { ...checked, ...(old && old.siteUrl !== site.url && { data: null, contentType: null, sourceUrl: null, version: null }) };
  await db.insert(siteIcons).values({ siteId: site.id, ...values }).onConflictDoUpdate({ target: siteIcons.siteId, set: values });
  return !!icon;
}

/** Once a week, or the next day when there was none. */
export async function refreshIconIfDue(site: IconSite, o: Parameters<typeof refreshIcon>[1] = {}) {
  const [old] = await db.select({ siteUrl: siteIcons.siteUrl, version: siteIcons.version, checkedAt: siteIcons.checkedAt }).from(siteIcons).where(eq(siteIcons.siteId, site.id));
  const age = (o.now ?? new Date()).getTime() - (old?.checkedAt.getTime() ?? 0);
  if (old && old.siteUrl === site.url && age < (old.version ? 7 * DAY : DAY)) return;
  await refreshIcon(site, o);
}

/** The saved file, for people who may see the site. */
export async function getSiteIcon(user: CurrentUser, siteId: string) {
  authorize(user, "core.sites.read");
  const [icon] = await db
    .select({ data: siteIcons.data, contentType: siteIcons.contentType, version: siteIcons.version })
    .from(siteIcons)
    .innerJoin(sites, eq(sites.id, siteIcons.siteId))
    .where(and(eq(siteIcons.siteId, siteId), siteScope(user)));
  return icon?.data && icon.contentType && icon.version ? { data: icon.data, contentType: icon.contentType, version: icon.version } : null;
}

/** Its address here. A new icon gets a new one, so browsers can keep it. */
export const iconSrc = (siteId: string, version: string | null) => (version ? `/api/sites/${siteId}/icon?v=${version}` : null);
