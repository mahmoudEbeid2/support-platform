import type { FetchMessageObject, ImapFlow, MessageStructureObject, SearchObject } from "imapflow";
import { plain } from "@/ui/plain";
import type { siteMailboxes } from "../schema";
import { imapClient, publicAddress, within, type Quota, type Resolve } from "../login/connect";
import { passwordOf } from "../login/service";
import { readFolders, trashOf } from "./folders";
import { hasFilter, MAX_MESSAGES, MB, SAMPLES, type CleanFolder, type CleanupRules, type Found, type FoundFolder, type SampleMessage } from "./words";

type Box = typeof siteMailboxes.$inferSelect;
export interface MailDeps { resolve?: Resolve; waitMs?: number }
/** A big folder takes its time to search. */
const SLOW_MS = 90_000;
const LOGIN_MS = 15_000;
const LOOK = 500;

/** Only to the server that is saved for this mailbox. The caller closes it. */
export async function openMail(box: Box, { resolve = publicAddress, waitMs = SLOW_MS }: MailDeps = {}, idleMs = waitMs): Promise<ImapFlow> {
  const login = Math.min(LOGIN_MS, waitMs);
  const ip = await within(login, resolve(box.incomingHost), () => undefined);
  const client = imapClient({ host: box.incomingHost, port: box.incomingPort, security: box.incomingSecurity }, ip, { user: box.username || box.address, pass: passwordOf(box) }, login, idleMs);
  await within(login * 2, client.connect(), () => client.authenticated || client.close());
  return client;
}
/** Where a preview was made. Another server would have other messages under the same numbers. */
export const serverKey = (b: Pick<Box, "incomingHost" | "incomingPort" | "username" | "address">) => `${b.username || b.address}@${b.incomingHost}:${b.incomingPort}`;

/** The connection is gone, so nothing more can be asked on it. */
export class Gone extends Error {
  code = "ECONNRESET";
}
/** What a server refused for one folder. Its own words stay out of it. */
export class FolderError extends Error {}
/** False means "no" from the server, or that it isn't there any more. */
export function assertUsable(client: ImapFlow) {
  if (!client.usable) throw new Gone("closed");
}

export async function listFolders(client: ImapFlow) {
  const list = await client.list();
  const folders = readFolders(list);
  return { folders, trash: trashOf(list, folders) };
}

export async function readSpace(client: ImapFlow): Promise<Quota | null> {
  const found = await client.getQuota("INBOX").catch(() => false as const);
  const storage = found ? found.storage : undefined;
  if (storage?.usage === undefined) return null;
  const mb = (bytes: number) => Math.round((bytes / MB) * 10) / 10;
  return { used: mb(storage.usage), limit: storage.limit ? mb(storage.limit) : null };
}

/* ---------- Which messages ---------- */

/** What the filters mean for one folder. Null: every message in it. */
export interface Filter { before: Date | null; overBytes: number | null; attachments: boolean; from: string; subject: string }

const DAY = 86_400_000;
/** `now`: of the preview. */
export function filterOf(r: CleanupRules, now = new Date()): Filter {
  let before = r.before ? new Date(`${r.before}T00:00:00Z`) : null;
  if (r.olderMonths) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - r.olderMonths, 1));
    // 31 August less six months is the last of February.
    d.setUTCDate(Math.min(now.getUTCDate(), new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    if (!before || d < before) before = d;
  }
  if (r.olderDays) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - r.olderDays));
    if (!before || d < before) before = d;
  }
  return { before, overBytes: r.largerMb ? r.largerMb * MB : null, attachments: r.attachments, from: r.from, subject: r.subject };
}

const ascii = (s: string) => /^[\x20-\x7e]+$/.test(s);
/** For the server, to have less to look at. A day too many and words it may not understand are left to `fits`. */
export function searchFor(f: Filter | null, skipFlagged: boolean): SearchObject {
  return {
    all: true, draft: false, ...(skipFlagged && { flagged: false }),
    ...(f?.before && { before: new Date(f.before.getTime() + DAY) }), ...(f?.overBytes && { larger: f.overBytes }),
    ...(f?.from && ascii(f.from) && { from: f.from }), ...(f?.subject && ascii(f.subject) && { subject: f.subject }),
  };
}

const hasFile = (s: MessageStructureObject | undefined): boolean =>
  !!s && (s.disposition?.toLowerCase() === "attachment" || !!s.dispositionParameters?.filename && s.disposition?.toLowerCase() !== "inline" || (s.childNodes ?? []).some(hasFile));
const dateOf = (v: Date | string | undefined) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const sender = (m: FetchMessageObject) => (m.envelope?.from ?? []).map((a) => [a.name, a.address && `<${a.address}>`].filter(Boolean).join(" ")).join(", ");
const has = (text: string | undefined, word: string) => plain(text ?? "").includes(plain(word));

/** Looked at again here: a server can take a search more loosely than we mean it. */
export function fits(m: FetchMessageObject, f: Filter | null, skipFlagged: boolean): boolean {
  const flags = new Set([...(m.flags ?? [])].map((x) => x.toLowerCase()));
  // Without the flags nobody knows if it is starred.
  if (!m.flags || flags.has("\\draft") || (skipFlagged && flags.has("\\flagged"))) return false;
  if (!f) return true;
  const date = dateOf(m.internalDate);
  return (!f.before || (!!date && date < f.before))
    && (!f.overBytes || (m.size ?? 0) > f.overBytes)
    && (!f.attachments || hasFile(m.bodyStructure))
    && (!f.from || has(sender(m), f.from))
    && (!f.subject || has(m.envelope?.subject, f.subject));
}

/** [1, 2, 3, 7] is "1:3,7". */
export function pack(uids: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < uids.length; i++) {
    const from = uids[i]!;
    while (uids[i + 1] === uids[i]! + 1) i++;
    out.push(uids[i] === from ? String(from) : `${from}:${uids[i]}`);
  }
  return out.join(",");
}
export const unpack = (set: string): number[] => (set ? set.split(",").flatMap((p) => {
  const [a, b = a] = p.split(":").map(Number) as [number, number?];
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}) : []);

/** Opens a folder, or says in our words that it can't be. */
export async function openFolder(client: ImapFlow, path: string, readOnly: boolean) {
  try {
    return await client.mailboxOpen(path, { readOnly });
  } catch {
    assertUsable(client);
    throw new FolderError("The server doesn't open this folder.");
  }
}

async function findIn(client: ImapFlow, folder: CleanFolder, f: Filter | null, skipFlagged: boolean, room: number, tick: () => Promise<unknown>, { samples = true, keep = [] }: Pick<FindOptions, "samples" | "keep"> = {}): Promise<{ found: FoundFolder; uids: string; more: boolean }> {
  const opened = await openFolder(client, folder.path, true);
  const found: FoundFolder = { ...folder, uidValidity: String(opened.uidValidity), messages: 0, bytes: 0, oldest: null, newest: null, sample: [] };
  if (!opened.exists) return { found, uids: "", more: false };
  let all = await client.search(searchFor(f, skipFlagged), { uid: true });
  // Some servers don't understand every question. Then we look at all of them.
  if (!Array.isArray(all)) {
    assertUsable(client);
    all = await client.search({ all: true }, { uid: true });
  }
  if (!Array.isArray(all)) {
    assertUsable(client);
    throw new FolderError("The server doesn't search in this folder.");
  }
  const kept = folder.role === "trash" ? keep.filter((k) => k.validity === null || k.validity === found.uidValidity) : [];
  if (kept.length) all = all.filter((uid) => !kept.some((k) => uid >= k.from && (k.to === null || uid < k.to)));
  all.sort((a, b) => a - b);
  const uids: number[] = [];
  let newest: { uid: number; at: number }[] = [];
  let more = false;
  for (let i = 0; i < all.length && !more; i += LOOK) {
    await tick();
    const seen: FetchMessageObject[] = [];
    for await (const m of client.fetch(pack(all.slice(i, i + LOOK)), { uid: true, flags: true, size: true, internalDate: true, ...((f?.from || f?.subject) && { envelope: true }), ...(f?.attachments && { bodyStructure: true }) }, { uid: true })) seen.push(m);
    for (const m of seen.sort((a, b) => a.uid - b.uid)) {
      if (!fits(m, f, skipFlagged)) continue;
      if (uids.length >= room) {
        more = true;
        break;
      }
      const date = dateOf(m.internalDate);
      uids.push(m.uid);
      found.messages++;
      found.bytes += m.size ?? 0;
      if (date) {
        const iso = date.toISOString();
        if (!found.oldest || iso < found.oldest) found.oldest = iso;
        if (!found.newest || iso > found.newest) found.newest = iso;
      }
      newest.push({ uid: m.uid, at: date?.getTime() ?? 0 });
    }
    newest = newest.sort((a, b) => b.at - a.at || b.uid - a.uid).slice(0, SAMPLES);
  }
  assertUsable(client);
  // The newest ones: if something is chosen by mistake, it shows there first.
  if (samples && newest.length) {
    const sample = new Map<number, SampleMessage>();
    for await (const m of client.fetch(pack(newest.map((n) => n.uid).sort((a, b) => a - b)), { uid: true, size: true, internalDate: true, envelope: true }, { uid: true })) {
      sample.set(m.uid, { date: dateOf(m.internalDate)?.toISOString() ?? null, from: sender(m).slice(0, 200), subject: (m.envelope?.subject ?? "").slice(0, 200), bytes: m.size ?? 0 });
    }
    found.sample = newest.flatMap((n) => sample.get(n.uid) ?? []);
  }
  return { found, uids: pack(uids), more };
}

/** Messages that were put into the trash by us, by their numbers there. `to`: the first one that isn't any more. */
export interface IntoTrash { validity: string | null; from: number; to: number | null }
export interface FindOptions {
  now?: Date;
  max?: number;
  tick?: () => Promise<unknown>;
  /** False: nobody will read them. */
  samples?: boolean;
  /** Stays in the trash, whatever the rules say. */
  keep?: IntoTrash[];
}

/** Looks, and changes nothing. Folders are only opened to read. */
export async function findMessages(client: ImapFlow, rules: CleanupRules, { now = new Date(), max = MAX_MESSAGES, tick = async () => undefined, samples, keep }: FindOptions = {}): Promise<{ found: Found; uids: Record<string, string> }> {
  const { folders, trash } = await listFolders(client);
  const found: Found = { folders: [], notes: [], more: false, trash };
  const uids: Record<string, string> = {};
  const filter = hasFilter(rules) ? filterOf(rules, now) : null;
  const whole = (f: CleanFolder) => (f.role === "junk" && rules.emptySpam) || (f.role === "trash" && rules.emptyTrash);
  if (rules.emptySpam && !folders.some((f) => f.role === "junk")) found.notes.push("There is no spam folder in this mailbox.");
  if (rules.emptyTrash && !folders.some((f) => f.role === "trash")) found.notes.push("There is no trash folder in this mailbox.");
  // The trash first: what is moved there later isn't part of it.
  const looked = folders.filter((f) => f.role !== "drafts" && (whole(f) || (filter && (rules.folders.includes(f.path) || !!rules.roles?.includes(f.role))))).sort((a, b) => Number(b.role === "trash") - Number(a.role === "trash") || Number(b.role === "junk") - Number(a.role === "junk"));
  let room = max;
  for (const folder of looked) {
    await tick();
    try {
      const r = await findIn(client, folder, whole(folder) ? null : filter, rules.skipFlagged, room, tick, { samples, keep });
      if (r.more) found.more = true;
      if (!r.found.messages) continue;
      room -= r.found.messages;
      found.folders.push(r.found);
      uids[folder.path] = r.uids;
    } catch (err) {
      if (!(err instanceof FolderError)) throw err;
      found.notes.push(`${folder.name}: ${err.message}`);
    }
  }
  return { found, uids };
}
