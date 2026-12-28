import { and, asc, eq, getTableName, inArray, lt, notInArray, or, sql } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import { logUserAction } from "@/core/activity/service";
import { loadCurrentUser } from "@/core/auth/context";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { removeFile } from "@/core/files/store";
import { jobDefs } from "@/registry";
import { siteDeletionParts, siteDeletions, siteOnboarding, sites } from "../schema";
import { byTable, rowsOf, siteData } from "./data";

type Deletion = typeof siteDeletions.$inferSelect;
/** Takes the jobs of a site out of the queue. False: one still runs. */
export type StopJobs = (siteId: string) => Promise<boolean>;

/** The backup, and a job that has to end first. After this it is given up, and nothing was deleted. */
const MAX_MINUTES = 60;
const MAX_ATTEMPTS = 5;
const PIECE = 500;

export const stopJobsWith = (boss: Pick<PgBoss, "findJobs" | "cancel">): StopJobs => async (siteId) => {
  let running = false;
  for (const def of jobDefs.values()) {
    const jobs = await boss.findJobs(def.key, { data: { siteId } });
    const waiting = jobs.filter((j) => j.state === "created" || j.state === "retry").map((j) => j.id);
    if (waiting.length) await boss.cancel(def.key, waiting);
    running ||= jobs.some((j) => j.state === "active");
  }
  return !running;
};

/** Writes the rows of the site as JSON, in pieces, without passwords or anything like them. Postgres does the work, so a long history never sits in our memory. */
async function writeSnapshot(d: Deletion) {
  await db.transaction(async (tx) => {
    await tx.delete(siteDeletionParts).where(eq(siteDeletionParts.deletionId, d.id));
    const found = await tx.execute<{ name: string }>(sql`select distinct column_name as name from information_schema.columns where table_schema = 'public' and (column_name ~ '(_enc|_hash)$' or data_type = 'bytea')`);
    const secret = sql.param(found.rows.map((r) => r.name));
    let at = 0;
    const put = (body: string) => tx.insert(siteDeletionParts).values({ deletionId: d.id, position: at++, body });
    await put(`{"domain":${JSON.stringify(d.domain)},"siteId":"${d.siteId}","takenAt":"${new Date().toISOString()}","tables":{`);
    let first = true;
    for (const [table, where] of byTable({ id: d.siteId, workspaceId: d.workspaceId })) {
      await put(`${first ? "" : ","}"${getTableName(table)}":[`);
      first = false;
      const { rowCount } = await tx.execute(sql`
        insert into ${siteDeletionParts} (deletion_id, position, body)
        select ${d.id}::uuid, ${at}::bigint + piece, case when piece > 0 then ',' else '' end || string_agg(line, E',\n')
        from (select (to_jsonb(${table}) - ${secret}::text[])::text as line, (row_number() over () - 1) / ${PIECE}::int as piece from ${table} where ${where}) lines
        group by piece`);
      at += rowCount ?? 0;
      await put("]");
    }
    await put("}}");
    await tx.update(siteDeletions).set({ status: "backup" }).where(eq(siteDeletions.id, d.id));
  }, { isolationLevel: "repeatable read" });
}

async function fail(d: Deletion, error: string) {
  await db.transaction(async (tx) => {
    await tx.delete(siteDeletionParts).where(eq(siteDeletionParts.deletionId, d.id));
    await tx.update(siteDeletions).set({ status: "failed", error }).where(and(eq(siteDeletions.id, d.id), notInArray(siteDeletions.status, ["done", "failed"])));
  });
}

/** Everything at once, or nothing. */
async function deleteRows(id: string) {
  await db.transaction(async (tx) => {
    const [d] = await tx.select().from(siteDeletions).where(eq(siteDeletions.id, id)).for("update");
    if (d?.status !== "ready") return;
    // Whoever wants to add something to the site waits here, and then finds no site.
    const [site] = await tx.select().from(sites).where(and(eq(sites.id, d.siteId), eq(sites.workspaceId, d.workspaceId))).for("update");
    if (!site) throw new UserError("The site is not there any more.");
    if (!site.archivedAt) throw new UserError("The site was restored in the meantime.");
    const user = await loadCurrentUser(d.requestedBy);
    if (!user?.isOwner || user.workspace.id !== d.workspaceId) throw new UserError("The person who asked for it is not an Owner any more.");

    for (const data of siteData()) await data.unlink?.(tx, site);
    const counts: Record<string, number> = {};
    const files: string[] = [];
    for (const { table, where, what, files: key } of rowsOf(site)) {
      if (key) files.push(...(await tx.select({ key }).from(table).where(where)).map((r) => String(r.key)));
      const { rowCount } = await tx.delete(table).where(where);
      if (what && rowCount) counts[what] = (counts[what] ?? 0) + rowCount;
    }
    await tx.update(siteDeletions).set({ status: "done", counts, files, error: null, doneAt: new Date() }).where(eq(siteDeletions.id, id));
    await logUserAction(tx, { ...user, ip: d.ip ?? undefined }, {
      action: "site.delete", target: { type: "site", id: site.id, name: site.domain },
      data: { deleted: counts, files: files.length, backup: `${d.fileName}.dump`, snapshot: `${d.fileName}.json` },
    });
  });
}

/** After the rows, so a file is never missing for a site that is still there. */
async function removeFiles(d: Deletion) {
  const left: string[] = [];
  for (const key of d.files) await removeFile(key).catch(() => left.push(key));
  await db.update(siteDeletions).set({ files: left }).where(eq(siteDeletions.id, d.id));
  if (left.length) throw new Error(`${left.length} file(s) could not be removed`);
}

async function step(d: Deletion, stop: StopJobs, now: Date) {
  if (d.status === "done") return removeFiles(d);
  if (now.getTime() - d.createdAt.getTime() > MAX_MINUTES * 60_000) {
    return fail(d, d.status === "backup" ? "The backup didn't come. Look at the backup container." : d.status === "stopping" ? "A job of this site didn't end." : "It took too long.");
  }
  if (d.status === "backup") return;
  // Again right before the end: someone could have started one.
  await db.update(siteOnboarding).set({ finishedAt: now }).where(and(eq(siteOnboarding.siteId, d.siteId), sql`${siteOnboarding.finishedAt} is null`));
  if (!(await stop(d.siteId))) return;
  if (d.status === "stopping") return writeSnapshot(d);
  await deleteRows(d.id);
  const [after] = await db.select().from(siteDeletions).where(eq(siteDeletions.id, d.id));
  if (after?.status === "done") await removeFiles(after);
}

/** The next step of every deletion that isn't finished. Runs every few seconds in the worker, and goes on where it was after a restart. */
export async function runDeletions(stop: StopJobs, now = new Date()) {
  const open = await db.select().from(siteDeletions).where(or(inArray(siteDeletions.status, ["stopping", "backup", "ready"]), and(eq(siteDeletions.status, "done"), sql`cardinality(${siteDeletions.files}) > 0`, lt(siteDeletions.attempts, MAX_ATTEMPTS)))).orderBy(asc(siteDeletions.createdAt));
  for (const d of open) {
    try {
      await step(d, stop, now);
    } catch (err) {
      if (err instanceof UserError) {
        await fail(d, err.message);
        continue;
      }
      console.error(`[site-deletion] ${d.id}:`, (err as Error).message);
      // The site may have been busy for a moment.
      if (d.status !== "done" && d.attempts + 1 >= MAX_ATTEMPTS) await fail(d, "It didn't work, and the log of the worker says why.");
      else await db.update(siteDeletions).set({ attempts: d.attempts + 1 }).where(eq(siteDeletions.id, d.id));
    }
  }
}
