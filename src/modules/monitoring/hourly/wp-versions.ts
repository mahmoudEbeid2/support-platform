import pLimit from "p-limit";
import { db } from "@/core/db/client";
import type { Fetcher } from "@/core/http/safe-fetch";
import { runHooks } from "@/core/modules/hooks";
import { readSnapshot, saveSnapshot } from "../problems";
import type { Apply, HourlyCtx, HourlySite } from "./types";

/** Once a day is enough, and polite: it asks the site for a small file of each plugin. */
const EVERY_MS = 20 * 3_600_000;
const MAX_PLUGINS = 40;
const VERSION = /^\d+(\.\d+){1,3}$/;

export interface Part { name: string; version: string }
export interface WpVersions {
  domain: string;
  core: string | null;
  /** By folder: "plugins/woocommerce", "themes/astra". */
  parts: Record<string, Part>;
}

/** The version of WordPress and the folders of its plugins and themes, as far as the homepage gives them away. */
export function seenInPage(html: string, pageUrl: string) {
  const core = html.match(/<meta[^>]+name=["']generator["'][^>]+content=["']WordPress ([\d.]+)["']/i)?.[1] ?? html.match(/\/wp-includes\/css\/dist\/block-library\/style(?:\.min)?\.css\?ver=([\d.]+)["'&]/)?.[1] ?? null;
  const { host } = new URL(pageUrl);
  const folders = new Map<string, string>();
  // In scripts the slashes are escaped.
  const text = html.replaceAll("\\/", "/");
  for (const m of text.matchAll(/\/wp-content\/((?:plugins|themes)\/[\w-][\w.-]*)\//g)) {
    const start = text.slice(Math.max(0, m.index - 300), m.index).match(/[^\s"'()<>,=]*$/)![0];
    const href = `${start}/wp-content/${m[1]}/`;
    if (!URL.canParse(href, pageUrl)) continue;
    const at = new URL(href, pageUrl);
    // Files on a CDN are copies. We only ask the site itself.
    if (at.host === host) folders.set(m[1]!, `${new URL(pageUrl).origin}${at.pathname}`);
  }
  return { core: core && VERSION.test(core) ? core : null, folders: [...folders].slice(0, MAX_PLUGINS) };
}

/** Its name and version, from the file every plugin and theme brings along. */
export function readPart(folder: string, text: string): Part | null {
  const theme = folder.startsWith("themes/");
  const head = text.slice(0, 8192);
  const version = head.match(theme ? /^[\s*]*Version:\s*([\d.]+)\s*$/im : /^[\s*]*Stable tag:\s*v?([\d.]+)\s*$/im)?.[1];
  const name = head.match(theme ? /^[\s*]*Theme Name:\s*(.+?)\s*$/im : /^\uFEFF?\s*===\s*(.+?)\s*===/)?.[1];
  return version && VERSION.test(version) ? { version, name: (name ?? folder.split("/")[1]!).replace(/\s+/g, " ").slice(0, 60) } : null;
}

export const isNewer = (version: string, than: string) => {
  const [a, b] = [version, than].map((v) => v.split(".").map(Number)) as [number[], number[]];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
};

async function readParts(folders: [string, string][], get: Fetcher, signal: AbortSignal) {
  const limit = pLimit(3);
  const found = await Promise.all(
    folders.map(([folder, url]) =>
      limit(async () => {
        const res = await get(`${url}${folder.startsWith("themes/") ? "style.css" : "readme.txt"}`, { signal, timeoutMs: 15_000, maxBytes: 16_384 }).catch(() => {
          signal.throwIfAborted();
          return null;
        });
        const part = res?.status === 200 ? readPart(folder, res.body) : null;
        return part ? [[folder, part] as const] : [];
      }),
    ),
  );
  return Object.fromEntries(found.flat());
}

/**
 * Notices updates of WordPress, plugins and themes, and tells the work log.
 * Only a higher version counts: a cached page can show an old one for a while,
 * and a plugin that is not on the homepage today is not gone.
 */
export async function wpUpdates(site: HourlySite, { home, get, signal, now }: HourlyCtx): Promise<Apply | null> {
  const last = await readSnapshot<WpVersions, object>(db, site.id, "wordpress");
  if (last && last.data.domain === site.domain && now().getTime() - last.takenAt.getTime() < EVERY_MS) return null;
  const page = await home();
  if (!page) return null;
  const { core, folders } = seenInPage(page.body, page.url);
  if (!core && !folders.length) return null;
  const parts = await readParts(folders, get, signal);
  return async (tx, at) => {
    const before = await readSnapshot<WpVersions, object>(tx, site.id, "wordpress");
    // Another run was faster.
    if (before?.takenAt.getTime() !== last?.takenAt.getTime()) return;
    const old = before?.data.domain === site.domain ? before.data : null;
    const updates: { name: string; from: string; to: string }[] = [];
    const next: WpVersions = { domain: site.domain, core: old?.core ?? core, parts: { ...old?.parts } };
    if (old?.core && core && isNewer(core, old.core)) {
      updates.push({ name: "WordPress", from: old.core, to: core });
      next.core = core;
    }
    for (const [folder, part] of Object.entries(parts)) {
      const known = old?.parts[folder];
      if (known && !isNewer(part.version, known.version)) continue;
      if (known) updates.push({ name: `${part.name}${folder.startsWith("themes/") ? " theme" : ""}`, from: known.version, to: part.version });
      next.parts[folder] = part;
    }
    await saveSnapshot(tx, site, "wordpress", at, { data: next });
    if (!updates.length) return;
    const short = updates.slice(0, 3).map((u) => `${u.name} ${u.to}`).join(", ");
    await runHooks(tx, site.workspaceId, "workDone", {
      workspaceId: site.workspaceId, siteId: site.id, type: "technical", source: "detected", authorId: null, at,
      title: `Updated ${short}${updates.length > 3 ? ` and ${updates.length - 3} more` : ""}`, description: updates.map((u) => `${u.name}: ${u.from} → ${u.to}`).join("\n"),
    });
  };
}
