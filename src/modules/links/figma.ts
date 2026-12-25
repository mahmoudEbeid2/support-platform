import { desc, eq, sql } from "drizzle-orm";
import { logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import type { CurrentUser } from "@/core/permissions/can";
import { findLink } from "./access";
import { links, linkVersions } from "./schema";

/** Only with `FIGMA_TOKEN`, a personal access token that may read file metadata and versions. Everything else works without it. */
export const figmaOn = () => !!process.env.FIGMA_TOKEN;

async function ask(path: string, get: Fetcher): Promise<Record<string, unknown>> {
  const res = await get(`https://api.figma.com/v1/${path}`, { headers: { "x-figma-token": process.env.FIGMA_TOKEN! }, timeoutMs: 15_000 });
  if (res.status === 403) throw new UserError("Figma refused. The token of the server is wrong or too old, or it may not read this.");
  if (res.status === 404) throw new UserError("The Figma account of the server can't open this file.");
  if (res.status === 429) throw new UserError("Figma asks us to wait. Try again in a few minutes.");
  if (res.status !== 200) throw new UserError(`Figma answered with error ${res.status}.`);
  return JSON.parse(res.body) as Record<string, unknown>;
}

/** The project the file is in. Null when there is no token or Figma doesn't say. */
export async function figmaProject(file: string, get: Fetcher = safeFetch): Promise<string | null> {
  if (!figmaOn()) return null;
  try {
    const meta = (await ask(`files/${encodeURIComponent(file)}/meta`, get)).file as { folder_name?: unknown } | undefined;
    return typeof meta?.folder_name === "string" ? meta.folder_name.slice(0, 200) : null;
  } catch {
    return null;
  }
}

interface FigmaVersion { id: string; created_at: string; label: string | null; description: string | null; user?: { handle?: string } }
const MAX_IMPORT = 50;

/** Brings the versions someone gave a name in Figma. Nothing changes about which one is current. Safe to run again. */
export async function importFigmaVersions(user: CurrentUser, linkId: string, get: Fetcher = safeFetch) {
  const link = await findLink(db, user, linkId, { manage: false });
  if (!figmaOn()) throw new UserError("FIGMA_TOKEN isn't set on the server.");
  const file = link.source === "figma" ? link.sourceMeta.file : undefined;
  if (!file) throw new UserError("This isn't a link to a Figma file.");
  const all = ((await ask(`files/${encodeURIComponent(file)}/versions?page_size=50`, get)).versions as FigmaVersion[] | undefined) ?? [];
  const named = all.filter((v) => v.label?.trim()).slice(0, MAX_IMPORT).reverse();
  return db.transaction(async (tx) => {
    await findLink(tx, user, linkId, { manage: true });
    const have = await tx.select({ number: linkVersions.number, externalId: linkVersions.externalId }).from(linkVersions).where(eq(linkVersions.linkId, linkId)).orderBy(desc(linkVersions.number));
    const fresh = named.filter((v) => !have.some((h) => h.externalId === v.id));
    if (!fresh.length) return { added: 0 };
    await tx.insert(linkVersions).values(fresh.map((v, i) => ({
      workspaceId: link.workspaceId, linkId, number: (have[0]?.number ?? 0) + i + 1, externalId: v.id, createdBy: user.id, createdAt: new Date(v.created_at),
      url: `https://www.figma.com/design/${encodeURIComponent(file)}?${new URLSearchParams({ "version-id": v.id })}`,
      note: [v.label, v.description, v.user?.handle && `In Figma by ${v.user.handle}`].filter(Boolean).join("\n").slice(0, 2000),
    })));
    await tx.update(links).set({ updatedAt: sql`now()` }).where(eq(links.id, linkId));
    await logUserAction(tx, user, { action: "link.import", target: { type: "link", id: link.id, name: link.name }, data: { ...(link.siteId && { siteId: link.siteId }), count: fresh.length } });
    return { added: fresh.length };
  });
}
