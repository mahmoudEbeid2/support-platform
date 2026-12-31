import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { and, eq, getTableName, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { describeAction } from "@/app/(app)/admin/activity/words";
import { activityLog } from "@/core/activity/schema";
import { hashPassword } from "@/core/auth/password";
import { encrypt } from "@/core/secrets/crypto";
import { db } from "@/core/db/client";
import { can, type CurrentUser } from "@/core/permissions/can";
import { rolePermissions } from "@/core/permissions/schema";
import { getRole, saveRole } from "@/core/permissions/service";
import { byTable, rowsOf } from "@/core/sites/deletion/data";
import { runDeletions, stopJobsWith } from "@/core/sites/deletion/run";
import { getDeletion, previewDeletion, requestDeletion } from "@/core/sites/deletion/service";
import { siteDeletionParts, siteDeletions, sites } from "@/core/sites/schema";
import { setSiteArchived } from "@/core/sites/service";
import { addMember, addSite, reload, setupWorkspace, unique } from "./helpers";

// Not real, any of them.
const PASSWORD = "fake-owner-pass-1";
const SECRET = "fake-secret-value";
const folder = process.env.UPLOADS_DIR!;
afterAll(() => rmSync(folder, { recursive: true, force: true }));

type Col = { t: string; c: string; type: string; udt: string; must: boolean; ref: string | null };
/** Every column of every table, from the database itself, so a new table can't be forgotten here. */
async function catalog() {
  const { rows } = await db.execute<Col>(sql`
    select c.table_name t, c.column_name c, c.data_type type, c.udt_name udt, (c.is_nullable = 'NO' and c.column_default is null) must,
      (select k.confrelid::regclass::text from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
        where k.contype = 'f' and k.conrelid = format('public.%I', c.table_name)::regclass and a.attname = c.column_name limit 1) ref
    from information_schema.columns c where c.table_schema = 'public' order by c.table_name, c.ordinal_position`);
  const out = new Map<string, Col[]>();
  for (const r of rows) out.set(r.t, [...(out.get(r.t) ?? []), r]);
  return out;
}
let tables: Awaited<ReturnType<typeof catalog>>;

let ws: Awaited<ReturnType<typeof setupWorkspace>>;
let owner: CurrentUser;
let n = 1000;
/** The passwords as the database has them. */
let sealed: string[] = [];
beforeEach(async () => {
  tables ??= await catalog();
  sealed = [];
  ws = await setupWorkspace();
  owner = (await addMember(ws.workspace.id, (await ws.role("owner")).id, { passwordHash: await hashPassword(PASSWORD) })).ctx;
});

const key = () => `${ws.workspace.id}/2026-12/${randomUUID()}`;
const onDisk = (k: string) => existsSync(join(folder, k));
function putFile(k: string) {
  mkdirSync(dirname(join(folder, k)), { recursive: true });
  for (const name of [k, `${k}.thumb`]) writeFileSync(join(folder, name), "x");
}

/** One row in every table that belongs to a site. `shared` holds what two sites can have together. */
async function fill(siteId: string, shared: Map<string, Record<string, unknown>>) {
  const ours = new Set([...byTable({ id: siteId, workspaceId: ws.workspace.id }).keys()].map(getTableName));
  const made = new Map<string, Record<string, unknown>>();
  const special: Record<string, () => Promise<Record<string, unknown>>> = {
    expiry_state: async () => ({ kind: "ssl", ref_id: siteId }),
    chat_reads: async () => ({ channel: siteId }),
    vault_shares: async () => ({ item_type: "mailbox", item_id: (await make("site_mailboxes")).id }),
    link_access: async () => ({ user_id: owner.id }),
    mailbox_access: async () => ({ user_id: owner.id }),
  };
  async function make(table: string): Promise<Record<string, unknown>> {
    if (table === "sites") return { id: siteId };
    const cache = ours.has(table) ? made : shared;
    const before = cache.get(table);
    if (before) return before;
    const values: Record<string, unknown> = { ...(await special[table]?.()) };
    for (const col of tables.get(table)!) {
      if (col.c in values) continue;
      if (col.ref === "workspaces") values[col.c] = ws.workspace.id;
      else if (col.ref === "users") { if (col.must) values[col.c] = owner.id; }
      else if (col.ref) { if (col.ref !== table && (col.must || ours.has(col.ref))) values[col.c] = (await make(col.ref))[tables.get(col.ref)!.some((x) => x.c === "id") ? "id" : "site_id"]; }
      else if (col.c === "storage_key") putFile((values[col.c] = key()) as string);
      else if (/_enc$/.test(col.c)) sealed.push((values[col.c] = encrypt(SECRET, { table, column: col.c, id: (values.id ??= randomUUID()) as string })) as string);
      else if (col.c === "webmail_url") values[col.c] = null;
      else if (col.must) {
        values[col.c] = col.type === "uuid" ? randomUUID() : col.type === "text" ? unique("v") : col.type === "jsonb" ? "{}" : col.type === "ARRAY" ? "{}" : col.type === "boolean" ? false
          : /timestamp|date/.test(col.type) ? new Date().toISOString() : ++n;
      }
    }
    // The site made some of them itself, when it was added.
    const cols = Object.keys(values);
    const { rows } = await db.execute<Record<string, unknown>>(sql`insert into ${sql.identifier(table)} (${sql.join(cols.map((c) => sql.identifier(c)), sql`, `)}) values (${sql.join(cols.map((c) => sql`${values[c]}`), sql`, `)}) on conflict do nothing returning *`);
    const row = rows[0] ?? { site_id: siteId };
    cache.set(table, row);
    return row;
  }
  for (const t of ours) await make(t);
  return made;
}
const rowsLeft = async (site: { id: string; workspaceId: string }) => Promise.all(rowsOf(site).map(async (r) => [getTableName(r.table), await db.$count(r.table, r.where)] as const));
/** Tables where the text appears anywhere. */
async function mentions(text: string) {
  const out: string[] = [];
  for (const t of tables.keys()) {
    const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int n from ${sql.identifier(t)} x where strpos(x::text, ${text}) > 0`);
    if (rows[0]!.n) out.push(t);
  }
  return out.sort();
}

const idle = async () => true;
const ask = (siteId: string, domain: string, password = PASSWORD, user = owner) => requestDeletion(user, siteId, { domain, password });
const statusOf = async (id: string) => (await getDeletion(owner, id)).status;
/** What the backup container says when it is done. */
const backedUp = (id: string) => db.update(siteDeletions).set({ status: "ready" }).where(and(eq(siteDeletions.id, id), eq(siteDeletions.status, "backup")));
async function archived(domain = `${unique("gone")}.example.com`) {
  const site = await addSite(owner, domain);
  await setSiteArchived(owner, site.id, true);
  return site;
}

it("knows every table that points at a site", async () => {
  const covered = new Set([...byTable({ id: randomUUID(), workspaceId: ws.workspace.id }).keys()].map(getTableName));
  // Only unlinked.
  const stays = new Set(["renewals"]);
  const missing = [...tables].filter(([t, cols]) => !covered.has(t) && !stays.has(t) && cols.some((c) => c.ref && covered.has(c.ref))).map(([t]) => t);
  expect(missing).toEqual([]);
});

describe("who may", () => {
  it("only an Owner, only an archived site, and only with the domain and the password", async () => {
    const live = await addSite(owner, `${unique("live")}.example.com`);
    await expect(ask(live.id, live.domain)).rejects.toThrow("Archive the site first");
    const site = await archived();
    const admin = await ws.add("admin", { passwordHash: await hashPassword(PASSWORD) });
    await expect(ask(site.id, site.domain, PASSWORD, admin.ctx)).rejects.toThrow("permission");
    await expect(previewDeletion(admin.ctx, site.id)).rejects.toThrow("permission");
    await expect(ask(site.id, "other.example.com")).rejects.toThrow(`Type ${site.domain}`);
    await expect(ask(site.id, site.domain, "fake-wrong-pass")).rejects.toThrow("not your password");
    await expect(ask(site.id, site.domain, "")).rejects.toThrow("not your password");
    const other = await setupWorkspace();
    await expect(ask(site.id, site.domain, PASSWORD, other.owner.ctx)).rejects.toThrow("Site not found");
    expect(await db.$count(siteDeletions, eq(siteDeletions.workspaceId, ws.workspace.id))).toBe(0);

    await ask(site.id, ` ${site.domain.toUpperCase()} `);
    await expect(ask(site.id, site.domain)).rejects.toThrow("already");
    await expect(setSiteArchived(owner, site.id, false)).rejects.toThrow("being deleted");
  });

  it("an old grant for archiving is worth nothing here, and archiving still works for admins", async () => {
    const role = await ws.role("admin");
    await db.insert(rolePermissions).values({ workspaceId: ws.workspace.id, roleId: role.id, permission: "core.sites.delete" });
    const admin = await ws.add("admin");
    expect(can(admin.ctx, "core.sites.delete")).toBe(false);
    expect(can(admin.ctx, "core.sites.archive")).toBe(true);
    expect((await getRole(db, ws.workspace.id, role.id)).permissions).not.toContain("core.sites.delete");
    await expect(saveRole(owner, null, { name: "Deleters", siteScope: "all", permissions: ["core.sites.read", "core.sites.delete"] })).rejects.toThrow("Only Owners");
  });
});

describe("deleting", () => {
  it("takes everything of the site and nothing of another one", async () => {
    const [gone, kept] = [await archived(), await addSite(owner, `${unique("kept")}.example.com`)];
    const shared = new Map<string, Record<string, unknown>>();
    const mine = await fill(gone.id, shared);
    const theirs = await fill(kept.id, shared);
    for (const [t, count] of await rowsLeft(gone)) if (!["snapshots", "baselines", "inbox_items"].includes(t)) expect([t, count > 0]).toEqual([t, true]);
    const account = shared.get("vault_accounts")!.id as string;
    // What other things remember about it.
    const ticket = mine.get("tickets")!.id as string;
    await db.execute(sql`insert into renewals (workspace_id, kind, name, renews_at, site_id) values (${ws.workspace.id}, 'hosting', 'Hosting', now(), ${gone.id})`);
    await db.execute(sql`insert into teams (workspace_id, name, site_scope, site_ids) values (${ws.workspace.id}, 'A', 'sites', array[${gone.id}, ${kept.id}]::uuid[])`);
    await db.execute(sql`insert into notification_rules (workspace_id, category, site_scope, site_ids) values (${ws.workspace.id}, 'tickets', 'sites', array[${gone.id}]::uuid[])`);
    await db.execute(sql`update tickets set previous_ticket_id = ${ticket}, source_event_id = ${mine.get("events")!.id} where id = ${theirs.get("tickets")!.id}`);
    await db.execute(sql`update work_log_entries set ticket_id = ${ticket}, ticket_number = 1 where site_id = ${kept.id}`);
    await db.execute(sql`update link_versions set ticket_id = ${ticket} where id = ${theirs.get("link_versions")!.id}`);
    await db.execute(sql`update redesign_pages set link_id = ${mine.get("links")!.id} where id = ${theirs.get("redesign_pages")!.id}`);
    await db.execute(sql`update chat_messages set reply_to_id = ${mine.get("chat_messages")!.id}, data = ${JSON.stringify({ type: "ticket", id: ticket })}::jsonb where id = ${theirs.get("chat_messages")!.id}`);
    await db.execute(sql`update ticket_links set href = ${`/chat/${gone.id}?m=1`} where id = ${theirs.get("ticket_links")!.id}`);
    await db.execute(sql`delete from ticket_links where id <> ${theirs.get("ticket_links")!.id} and ticket_id = ${theirs.get("tickets")!.id}`);
    const before = (await rowsLeft(kept)).filter(([t]) => t !== "ticket_links");
    const files = ["ticket_attachments", "chat_attachments", "link_files"].map((t) => mine.get(t)!.storage_key as string);
    const others = ["ticket_attachments", "chat_attachments", "link_files"].map((t) => theirs.get(t)!.storage_key as string);
    expect(files.every(onDisk)).toBe(true);

    const preview = await previewDeletion(owner, gone.id);
    expect(preview.counts).toMatchObject({ Tickets: 1, "Ticket files": 1, Incidents: 1, "Work log entries": 1, "Messages of the chat channel": 1, "Mailboxes, with their passwords": 1, "Versions of links": 1 });
    expect(preview.stays).toEqual(expect.arrayContaining([expect.objectContaining({ count: 1, text: expect.stringContaining("Vault accounts") }), expect.objectContaining({ count: 1, text: expect.stringContaining("Renewals") })]));

    const id = await ask(gone.id, gone.domain);
    await runDeletions(idle);
    // The snapshot is written, and nothing goes before the backup is there.
    expect(await statusOf(id)).toBe("backup");
    await runDeletions(idle);
    expect(await db.$count(sites, eq(sites.id, gone.id))).toBe(1);
    const parts = await db.select().from(siteDeletionParts).where(eq(siteDeletionParts.deletionId, id)).orderBy(siteDeletionParts.position);
    const text = parts.map((p) => p.body).join("\n");
    const snapshot = JSON.parse(text);
    expect(snapshot.domain).toBe(gone.domain);
    expect(snapshot.tables.tickets).toMatchObject([{ id: ticket, site_id: gone.id }]);
    expect(snapshot.tables.site_mailboxes).toHaveLength(1);
    expect(snapshot.tables.sites[0].domain).toBe(gone.domain);
    expect(sealed.length).toBeGreaterThan(2);
    expect(sealed.some((s) => text.includes(s))).toBe(false);
    expect(text).not.toMatch(/"\w+_(enc|hash)"/);
    // The backup container does this once the file is written.
    await db.delete(siteDeletionParts).where(eq(siteDeletionParts.deletionId, id));

    await backedUp(id);
    await runDeletions(idle);
    const done = await getDeletion(owner, id);
    expect(done).toMatchObject({ status: "done", files: [], error: null, counts: preview.counts });
    expect((await rowsLeft(gone)).filter(([, count]) => count)).toEqual([]);
    expect(await mentions(gone.id)).toEqual(["activity_log", "site_deletions"]);
    expect(await mentions(ticket)).toEqual([]);
    expect(files.some((f) => onDisk(f) || onDisk(`${f}.thumb`))).toBe(false);
    // The other site is as it was, and so is the account they shared.
    expect((await rowsLeft(kept)).filter(([t]) => t !== "ticket_links")).toEqual(before);
    expect(others.every(onDisk)).toBe(true);
    const { rows } = await db.execute(sql`select a.secret_enc, s.site_id from vault_accounts a join vault_account_sites s on s.account_id = a.id where a.id = ${account}`);
    expect(rows).toEqual([{ secret_enc: shared.get("vault_accounts")!.secret_enc, site_id: kept.id }]);
    expect(sealed).toContain(rows[0]!.secret_enc);

    const [log] = await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, ws.workspace.id), eq(activityLog.action, "site.delete"))).orderBy(activityLog.createdAt);
    expect(log).toMatchObject({ actorUserId: owner.id, targetName: gone.domain, data: { deleted: preview.counts, files: 3, backup: `${done.fileName}.dump`, snapshot: `${done.fileName}.json` } });
    expect(sealed.some((s) => JSON.stringify(log).includes(s))).toBe(false);
    expect(describeAction("site.delete")).toEqual({ text: "deleted", showsTarget: true, after: "permanently" });
  });

  it("waits for a job that still runs, before the snapshot and before the end", async () => {
    const site = await archived();
    const id = await ask(site.id, site.domain);
    await runDeletions(async () => false);
    expect(await statusOf(id)).toBe("stopping");
    await runDeletions(idle);
    await backedUp(id);
    await runDeletions(async () => false);
    expect(await statusOf(id)).toBe("ready");
    expect(await db.$count(sites, eq(sites.id, site.id))).toBe(1);
  });

  it("takes only the waiting jobs of this site out of the queue", async () => {
    const jobs = [{ id: "a", state: "created" }, { id: "b", state: "retry" }, { id: "c", state: "completed" }];
    const cancel = vi.fn(async () => ({}));
    const findJobs = vi.fn(async (name: string) => (name === "site.onboard" ? jobs : []));
    const boss = { findJobs, cancel } as unknown as Parameters<typeof stopJobsWith>[0];
    expect(await stopJobsWith(boss)("some-site")).toBe(true);
    expect(findJobs).toHaveBeenCalledWith("site.onboard", { data: { siteId: "some-site" } });
    expect(cancel.mock.calls).toEqual([["site.onboard", ["a", "b"]]]);
    jobs.push({ id: "d", state: "active" });
    expect(await stopJobsWith(boss)("some-site")).toBe(false);
  });

  it("deletes nothing without a backup, after a restore, or when the person is no Owner any more", async () => {
    const [late, back, left] = [await archived(), await archived(), await archived()];
    const second = await addMember(ws.workspace.id, (await ws.role("owner")).id, { passwordHash: await hashPassword(PASSWORD) });
    const ids = [await ask(late.id, late.domain), await ask(back.id, back.domain), await ask(left.id, left.domain, PASSWORD, second.ctx)] as const;
    await runDeletions(idle);
    await backedUp(ids[1]);
    await backedUp(ids[2]);
    await db.update(sites).set({ archivedAt: null }).where(eq(sites.id, back.id));
    await db.execute(sql`update workspace_members set role_id = ${(await ws.role("admin")).id} where id = ${second.member.id}`);
    await runDeletions(idle);
    expect(await getDeletion(owner, ids[1])).toMatchObject({ status: "failed", error: expect.stringContaining("restored") });
    expect(await getDeletion(owner, ids[2])).toMatchObject({ status: "failed", error: expect.stringContaining("not an Owner") });
    await runDeletions(idle, new Date(Date.now() + 61 * 60_000));
    expect(await getDeletion(owner, ids[0])).toMatchObject({ status: "failed", error: expect.stringContaining("backup") });
    // Too late: the container can't start it any more.
    await backedUp(ids[0]);
    await runDeletions(idle);
    for (const s of [late, back, left]) expect(await db.$count(sites, eq(sites.id, s.id))).toBe(1);
    expect(await db.$count(siteDeletionParts, eq(siteDeletionParts.deletionId, ids[0]))).toBe(0);
    // It can be asked again.
    await ask(late.id, late.domain, PASSWORD, await reload(owner));
  });

  it("is all or nothing", async () => {
    const site = await archived();
    const made = await fill(site.id, new Map());
    const before = await rowsLeft(site);
    const id = await ask(site.id, site.domain);
    await runDeletions(idle);
    await backedUp(id);
    // Something nobody knows about still points at the ticket.
    await db.execute(sql`create table surprise (ticket_id uuid references tickets(id))`);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await db.execute(sql`insert into surprise values (${made.get("tickets")!.id})`);
      await runDeletions(idle);
      expect(await getDeletion(owner, id)).toMatchObject({ status: "ready", attempts: 1 });
      expect(await rowsLeft(site)).toEqual(before);
      for (let i = 0; i < 4; i++) await runDeletions(idle);
      expect(await statusOf(id)).toBe("failed");
      expect(onDisk(made.get("ticket_attachments")!.storage_key as string)).toBe(true);
    } finally {
      quiet.mockRestore();
      await db.execute(sql`drop table surprise`);
    }
  });
});

describe("the backup container", () => {
  const BASH = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
  const PSQL = `#!/usr/bin/env bash
out=''; while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; -c) q=$2; shift ;; esac; shift; done
echo "$q" >> calls
case "$q" in
  *"status = 'backup' order"*) echo "$ROW" ;;
  "select body"*) echo '{"ok":1}' > "$out" ;;
esac
`;
  const run = (row: string, dump = "exit 0") => {
    const dir = mkdtempSync(join(tmpdir(), "backup-"));
    try {
      mkdirSync(join(dir, "bin"));
      mkdirSync(join(dir, "out"));
      const script = readFileSync("docker/backup.sh", "utf8").replace("DIR=/backups", "DIR=out").replace("UPLOADS=/uploads", "UPLOADS=none");
      for (const [name, text] of [["psql", PSQL], ["pg_dump", `#!/usr/bin/env bash\necho dump >> calls\n[ -f "$3" ] || echo x > "$3"\n${dump}\n`], ["backup.sh", script]] as const) {
        writeFileSync(join(dir, "bin", name), text);
        chmodSync(join(dir, "bin", name), 0o755);
      }
      const r = spawnSync(BASH, ["bin/backup.sh", "sites"], { cwd: dir, encoding: "utf8", env: { ...process.env, ROW: row, PATH: join(dir, "bin") + delimiter + process.env.PATH } });
      const names = ["json", "dump", "json.part", "dump.part"].filter((e) => existsSync(join(dir, "out", `deleted-a.example.com-1.${e}`)));
      return { calls: existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : "", names, out: r.stdout + r.stderr };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const ROW = "11111111-1111-4111-8111-111111111111 deleted-a.example.com-1";

  it("says ready only after both files are there", { timeout: 60_000 }, () => {
    const ok = run(ROW);
    expect(ok.names).toEqual(["json", "dump"]);
    expect(ok.calls.indexOf("dump")).toBeLessThan(ok.calls.indexOf("status = 'ready'"));
    const bad = run(ROW, "exit 1");
    expect(bad.names).toEqual([]);
    expect(bad.calls).toContain("status = 'failed'");
    expect(bad.calls).not.toContain("'ready'");
  });
  it("does nothing without a request, or for a name that isn't ours", { timeout: 60_000 }, () => {
    for (const row of ["", "11111111-1111-4111-8111-111111111111 ../x", "1'; drop deleted-a.example.com-1"]) expect(run(row)).toMatchObject({ names: [], calls: expect.not.stringContaining("dump") });
  });
});
