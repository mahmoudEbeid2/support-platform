import { and, eq, sql } from "drizzle-orm";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import { findSiteName } from "./discovery";
import { sites } from "./schema";
import { shortName } from "./short-name";

const AT_ONCE = 4;

/**
 * Names that are still the whole title of the page get a short one. Whoever typed a name
 * keeps it, also when that is the title. It runs when the worker starts, and finds nothing the next time.
 */
export async function shortenNames(get: Fetcher = safeFetch, workspaceId?: string) {
  const long = await db.select().from(sites).where(and(
    workspaceId ? eq(sites.workspaceId, workspaceId) : undefined,
    sql`${sites.name} = btrim(left(${sites.discovery}->>'title', 120))`,
    // Looked at before: that is the best name there is.
    sql`not (${sites.discovery} ? 'siteName')`,
    sql`not exists (select 1 from ${activityLog} where ${activityLog.targetType} = 'site' and ${activityLog.targetId} = ${sites.id}::text and ${activityLog.action} = 'site.update' and ${activityLog.data} ? 'name')`,
  ));
  let changed = 0;
  const one = async (s: (typeof long)[number]) => {
    const siteName = await get(s.discovery!.url).then((r) => (r.status < 400 ? findSiteName(r.body) : null)).catch(() => null);
    const name = shortName({ siteName, title: s.discovery!.title, domain: s.domain });
    // Unless someone changed it meanwhile.
    const done = await db.update(sites).set({ name, discovery: sql`${sites.discovery} || ${JSON.stringify({ siteName })}::jsonb` }).where(and(eq(sites.id, s.id), eq(sites.name, s.name))).returning({ id: sites.id });
    if (done.length && name !== s.name) changed++;
  };
  for (let i = 0; i < long.length; i += AT_ONCE) await Promise.all(long.slice(i, i + AT_ONCE).map((s) => one(s).catch((err: Error) => console.error(`[names] ${s.domain}:`, err.message))));
  return changed;
}
