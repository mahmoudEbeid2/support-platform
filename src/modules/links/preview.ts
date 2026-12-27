import { inPageThread } from "@/core/html/page-thread";
import { PageUnreadable } from "@/core/html/unreadable";
import { findIcon } from "@/core/sites/icons";
import { describeError, safeFetch, type Fetcher, type FetchResult } from "@/core/http/safe-fetch";
import type { HealthState } from "./constants";
import type { pageMeta } from "./page-meta";
import { detectSource, type Source, type SourceKey } from "./source";

/** `unsure`: it refuses programs, so we learn nothing. `gone`: the source says there is nothing. `down`: no answer now, which can pass. */
export type Opens = "ok" | "private" | "unsure" | "gone" | "down";
const readMeta = inPageThread<typeof pageMeta>("pageMeta");
export interface Look { opens: Opens; note: string; title: string | null; image: string | null }

const HTML = { maxBytes: 1024 * 1024, timeoutMs: 12_000, headers: { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", "accept-language": "en" } };
const LOGIN = /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|auth\.services\.adobe\.com)$/;

/** What an answer says about whether people can open the link. */
export function readAnswer(source: SourceKey, res: Pick<FetchResult, "status" | "url" | "body">): { opens: Opens; note: string } {
  const host = new URL(res.url).hostname;
  if (LOGIN.test(host) || (source === "dropbox" && /^\/login/.test(new URL(res.url).pathname))) return { opens: "private", note: "It asks for a login" };
  // Canva, Behance and sites behind a firewall refuse every program, also for what is public.
  if (res.status === 403 && !source.startsWith("google")) return { opens: "unsure", note: "It doesn't let us look" };
  if (res.status === 401 || res.status === 403) return { opens: "private", note: "It asks for a login" };
  // Google answers 400 for a file that was never there.
  if (res.status === 404 || res.status === 410 || (source.startsWith("google") && res.status === 400)) return { opens: "gone", note: `Not found (${res.status})` };
  if (source === "dropbox" && /<title>\s*Dropbox - (Error|Link not found|File Deleted)/i.test(res.body)) return { opens: "gone", note: "Dropbox says the file isn't there" };
  if (res.status === 429 || res.status >= 500) return { opens: "down", note: `Error ${res.status}` };
  return res.status < 400 ? { opens: "ok", note: "" } : { opens: "down", note: `Error ${res.status}` };
}

const tidy = (s: string | undefined | null) => s?.replace(/\s+/g, " ").trim().slice(0, 200) || null;
const web = (href: string | undefined, base: string) => {
  try {
    const url = new URL(href ?? "", base);
    return href && /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};
/** Names of the service that say nothing about the file. */
const NOTHING = /^(figma|canva|dropbox|google (drive|docs|sheets|slides)|onedrive|sharepoint|behance|sign in.*|log ?in.*)$/i;
const SUFFIX = / [-–|] (Google (Drive|Docs|Sheets|Slides)|Dropbox|Canva|Figma|Behance|Adobe XD)$/i;

/** Opens a link once: does it open, what is it called, and is there a picture of it. */
export async function look(url: string, get: Fetcher = safeFetch): Promise<Look> {
  const { key } = detectSource(url) ?? ({ key: "web" } as Source);
  try {
    if (key === "figma") return await lookFigma(url, get);
    const res = await get(url, HTML);
    const answer = readAnswer(key, res);
    if (answer.opens !== "ok") return { ...answer, title: null, image: null };
    // It answered, so it opens. That we can't look inside is not the fault of the link.
    const meta = await readMeta(res.body).catch((err: unknown) => {
      if (err instanceof PageUnreadable) return err;
      throw err;
    });
    if (meta instanceof PageUnreadable) return { opens: "ok", note: meta.message, title: null, image: null };
    const title = tidy(meta.title)?.replace(SUFFIX, "") ?? null;
    return { ...answer, title: title && NOTHING.test(title) ? null : title, image: web(meta.image, res.url) };
  } catch (err) {
    const note = describeError(err);
    return { opens: /ENOTFOUND/.test(note) ? "gone" : "down", note, title: null, image: null };
  }
}

/** Figma's pages refuse programs, but it tells the name and gives a picture of public files here, without a key. */
async function lookFigma(url: string, get: Fetcher): Promise<Look> {
  const res = await get(`https://www.figma.com/api/oembed?${new URLSearchParams({ url })}`, { maxBytes: 100_000, timeoutMs: 12_000 });
  // The same answer for a private file and for one that is gone.
  if ([400, 401, 403, 404].includes(res.status)) return { opens: "private", note: "Figma doesn't show it to people without access", title: null, image: null };
  if (res.status !== 200) return { opens: "down", note: `Error ${res.status}`, title: null, image: null };
  const data = JSON.parse(res.body) as { title?: unknown; thumbnail_url?: unknown };
  return { opens: "ok", note: "", title: tidy(typeof data.title === "string" ? data.title : null), image: web(typeof data.thumbnail_url === "string" ? data.thumbnail_url : undefined, url) };
}

/** A small picture of it, or the icon of the page. Drawn again here, so nothing of the original file is kept. */
export async function fetchPicture(url: string, image: string | null, get: Fetcher = safeFetch): Promise<Buffer | null> {
  const { default: sharp } = await import("sharp");
  const draw = async (data: Buffer, size: number) => sharp(data, { limitInputPixels: 50_000_000 }).resize(size, size, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  const isSvg = (b: Buffer) => /<svg[\s>]/i.test(b.toString("utf8", 0, 2000));
  try {
    if (image) {
      const res = await get(image, { binary: true, maxBytes: 8 * 1024 * 1024, timeoutMs: 12_000 });
      if (res.status === 200 && res.bytes?.length && !isSvg(res.bytes)) return await draw(res.bytes, 1200);
    }
  } catch { /* The icon then. */ }
  if (detectSource(url)?.key !== "web") return null;
  try {
    const page = await get(url, HTML);
    const icon = await findIcon(page.body, page.url, get);
    return icon && !isSvg(icon.data) ? await draw(icon.data, 256) : null;
  } catch {
    return null;
  }
}

/** Two failures in a row before we say it is broken. Something that was never public is never broken. */
export function nextHealth(before: { health: HealthState; healthFailures: number }, opens: Opens): { health: HealthState; healthFailures: number } {
  if (opens === "ok") return { health: "ok", healthFailures: 0 };
  if (opens === "unsure") return { health: before.health === "unknown" ? "private" : before.health, healthFailures: 0 };
  // It was public and isn't any more: for whoever has the link that is the same as gone.
  if (opens === "private" && before.health !== "ok" && before.health !== "broken") return { health: "private", healthFailures: 0 };
  if (opens === "down" && before.health === "private") return { health: "private", healthFailures: 0 };
  const healthFailures = before.healthFailures + 1;
  return { health: healthFailures >= 2 ? "broken" : before.health, healthFailures };
}
