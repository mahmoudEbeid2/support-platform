import { and, eq, isNull } from "drizzle-orm";
import { logUserAction } from "@/core/activity/service";
import { clients } from "@/core/clients/schema";
import { slugify } from "@/core/clients/service";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { authorize, authorizeEverywhere, type CurrentUser } from "@/core/permissions/can";
import { httpUrl } from "@/core/validation";
import { LINK_TYPES, type LinkType } from "./constants";
import { parseDomain } from "./domain";
import { sites } from "./schema";
import { createSite, type SiteInput } from "./service";

const MAX_ROWS = 1000;

/** RFC 4180: quoted fields, escaped quotes, CRLF. Detects `;`, used by Excel in many locales. */
export function parseCsv(text: string): Record<string, string>[] {
  const src = text.replace(/^\uFEFF/, "");
  const header = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = header.split(";").length > header.split(",").length ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const endField = () => {
    row.push(field.trim());
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (src[i + 1] === '"') field += src[++i];
      else quoted = false;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) endField();
    else if (c === "\n") endRow();
    else field += c;
  }
  if (field || row.length) endRow();
  const [keys = [], ...body] = rows.filter((r) => r.some(Boolean));
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
}

function parseRecords(text: string): Record<string, unknown>[] {
  const t = text.trim();
  if (!t) throw new UserError("The file is empty.");
  if (!/^\uFEFF?[[{]/.test(t)) return parseCsv(t);
  let json: unknown;
  try {
    json = JSON.parse(t.replace(/^\uFEFF/, ""));
  } catch {
    throw new UserError("This is not valid JSON.");
  }
  const list = Array.isArray(json) ? json : (json as { sites?: unknown }).sites;
  if (!Array.isArray(list)) throw new UserError('Expected a JSON array, or an object with a "sites" array.');
  return list.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null);
}

export interface ImportRow {
  line: number;
  status: "new" | "duplicate" | "invalid";
  message?: string;
  domain: string;
  name: string;
  client: string;
  site?: SiteInput;
  legacy?: Record<string, unknown>;
}

/** Fields that only existed in v1. */
const LEGACY = ["technicalStatus", "designStatus", "needsUpdate"];

function parseLinks(raw: unknown) {
  const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  const links = list.flatMap((l) => {
    const href = httpUrl.safeParse(l?.url ?? l?.href);
    if (!href.success) return [];
    const type = String(l.type ?? "").replace("newDesign", "new_design");
    const known = (LINK_TYPES as readonly string[]).includes(type);
    const color = /^#[0-9a-f]{6}$/i.test(String(l.color)) ? String(l.color) : null;
    const label = String(l.label ?? l.name ?? (known ? "" : type)).slice(0, 80);
    return [{ type: known ? (type as LinkType) : ("other" as const), label, url: href.data, color }];
  });
  return { links, skipped: list.length - links.length };
}

function toRow(r: Record<string, unknown>, line: number): ImportRow {
  const fields = new Map(Object.entries(r).map(([k, v]) => [k.toLowerCase().replace(/[\s_-]/g, ""), v]));
  const str = (...keys: string[]) => {
    for (const k of keys) {
      const v = fields.get(k);
      if (typeof v === "string" && v.trim()) return v.trim();
      if (typeof v === "number") return String(v);
    }
    return "";
  };
  const address = str("domain", "url", "website");
  const base = { line, client: str("client", "clientname"), domain: address, name: str("name", "title") };
  try {
    if (!address) throw new UserError("No domain or url.");
    const { domain } = parseDomain(address);
    const rawUrl = str("url", "website") || `https://${domain}/`;
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const sitemapUrl = str("sitemapurl", "sitemap") || null;
    if (!httpUrl.safeParse(url).success) throw new UserError("Invalid url.");
    if (sitemapUrl && !httpUrl.safeParse(sitemapUrl).success) throw new UserError("Invalid sitemap url.");
    const { links, skipped } = parseLinks(fields.get("links"));
    const legacy = Object.fromEntries(LEGACY.filter((k) => r[k] !== undefined && r[k] !== "").map((k) => [k, r[k]]));
    const name = (base.name || domain).slice(0, 120);
    return {
      ...base,
      domain,
      name,
      status: "new",
      message: skipped ? `${skipped} link(s) without a valid URL will be skipped.` : undefined,
      site: { name, domain, url, clientId: null, sitemapUrl, externalId: str("externalid") || null, notes: str("notes"), links },
      legacy: Object.keys(legacy).length ? legacy : undefined,
    };
  } catch (err) {
    if (err instanceof UserError) return { ...base, status: "invalid", message: err.message };
    throw err;
  }
}

/** Writes nothing. `importSites` runs the same code, so the preview is what you get. */
export async function previewImport(user: CurrentUser, text: string): Promise<ImportRow[]> {
  authorizeEverywhere(user, "core.sites.write");
  const records = parseRecords(text);
  if (records.length > MAX_ROWS) throw new UserError(`Import at most ${MAX_ROWS} sites at a time.`);
  const existing = await db
    .select({ domain: sites.domain })
    .from(sites)
    .where(and(eq(sites.workspaceId, user.workspace.id), isNull(sites.archivedAt)));
  const seen = new Set(existing.map((s) => s.domain));
  return records.map((r, i) => {
    const row = toRow(r, i + 1);
    if (row.status !== "new") return row;
    if (seen.has(row.domain)) return { ...row, status: "duplicate", message: "Already in the system, or repeated in the file." };
    seen.add(row.domain);
    return row;
  });
}

/** Imports the new rows, all or nothing. Unknown client names are created. */
export async function importSites(user: CurrentUser, text: string) {
  const rows = (await previewImport(user, text)).filter((r) => r.status === "new");
  if (!rows.length) throw new UserError("There is nothing new to import.");
  if (rows.some((r) => r.client)) authorize(user, "core.clients.manage");
  const workspaceId = user.workspace.id;
  const batch = crypto.randomUUID();
  const ids: string[] = [];
  await db.transaction(async (tx) => {
    const known = await tx.select({ id: clients.id, slug: clients.slug }).from(clients).where(eq(clients.workspaceId, workspaceId));
    const bySlug = new Map(known.map((c) => [c.slug, c.id]));
    for (const row of rows) {
      const slug = slugify(row.client);
      let clientId = bySlug.get(slug) ?? null;
      if (slug && !clientId) {
        const [c] = await tx.insert(clients).values({ workspaceId, name: row.client, slug }).returning({ id: clients.id });
        clientId = c!.id;
        bySlug.set(slug, clientId);
      }
      ids.push((await createSite(user, { ...row.site!, clientId }, { legacy: row.legacy, batch, tx })).id);
    }
    await logUserAction(tx, user, {
      action: "site.import",
      target: { type: "workspace", id: workspaceId, name: user.workspace.name },
      data: { count: rows.length },
    });
  });
  return ids;
}
