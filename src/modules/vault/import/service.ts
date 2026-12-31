import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { getDomain } from "tldts";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { authorize, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { peopleWho } from "@/core/recipients/people";
import { decrypt, encrypt, parseKey } from "@/core/secrets/crypto";
import { siteAccess, sites } from "@/core/sites/schema";
import { createSite } from "@/core/sites/service";
import { uuid } from "@/core/validation";
import { logVault } from "../audit";
import { giveItem, sealed, visibleMailboxes } from "../items";
import { loginResult, recordLogin, testTyped, type Tested } from "../login/service";
import { SETTING_KEYS, type LoginResult, type MailSettings } from "../login/words";
import { insertMailbox, mailboxInput, type MailboxInput } from "../mailboxes";
import { siteMailboxes } from "../schema";
import { MAX_ROWS } from "./read";

/** An existing site, or the domain of a new one. */
export type Target = { siteId: string } | { create: string };
export interface Plan {
  sites: { id: string; name: string; domain: string }[];
  /** This person may add sites. */
  canCreate: boolean;
  /** By the domain of the addresses. `create`: the site it would need. Null for gmail.com and the like. */
  domains: Record<string, { siteId: string | null; create: string | null }>;
  /** Addresses that are saved already, with where and how. */
  existing: Record<string, { id: string; siteId: string; settings: MailSettings }>;
}

/** Everyone has an address there, so it says nothing about a site. */
const SHARED = new Set(["gmail.com", "googlemail.com", "hotmail.com", "outlook.com", "live.com", "msn.com", "yahoo.com", "ymail.com", "icloud.com", "me.com", "yandex.com", "yandex.ru", "mail.ru", "aol.com", "gmx.com", "gmx.net", "gmx.de", "web.de", "proton.me", "protonmail.com", "hotmail.com.tr", "mynet.com"]);

/** The site of an address: its own domain, the nearest one above it, or another one of the same company. */
export function matchSite(domain: string, list: { id: string; domain: string; registrableDomain: string }[]) {
  const above = list.filter((s) => domain === s.domain || domain.endsWith(`.${s.domain}`)).sort((a, b) => b.domain.length - a.domain.length)[0];
  if (above) return above.id;
  const root = getDomain(domain);
  const same = list.filter((s) => s.registrableDomain === root).sort((a, b) => a.domain.length - b.domain.length);
  return same[0]?.id ?? null;
}

/** What we know about these addresses. Passwords are not needed for it, so they don't come here. */
export async function planImport(user: CurrentUser, addresses: string[]): Promise<Plan> {
  authorize(user, "vault.manage");
  const list = [...new Set(z.array(z.string().max(320)).max(MAX_ROWS).parse(addresses).map((a) => a.toLowerCase()))];
  const [mine, saved] = await Promise.all([
    db.select({ id: sites.id, name: sites.name, domain: sites.domain, registrableDomain: sites.registrableDomain }).from(sites).where(and(siteScope(user), isNull(sites.archivedAt))).orderBy(asc(sites.name)),
    list.length ? db.select().from(siteMailboxes).where(and(visibleMailboxes(user), inArray(siteMailboxes.address, list), isNull(siteMailboxes.archivedAt))) : [],
  ]);
  const domains = [...new Set(list.map((a) => a.split("@")[1]).filter((d) => !!d))] as string[];
  return {
    sites: mine.map(({ id, name, domain }) => ({ id, name, domain })),
    canCreate: canEverywhere(user, "core.sites.write"),
    domains: Object.fromEntries(domains.map((d) => [d, { siteId: SHARED.has(d) ? null : matchSite(d, mine), create: SHARED.has(d) ? null : getDomain(d) }])),
    existing: Object.fromEntries(saved.map((b) => [b.address, { id: b.id, siteId: b.siteId, settings: Object.fromEntries(SETTING_KEYS.map((k) => [k, b[k]])) as unknown as MailSettings }])),
  };
}

/* ---------- Tests ---------- */

const PROOF_HOURS = 24;
const proofPlace = (user: CurrentUser) => ({ table: "site_mailboxes", column: "login_proof", id: user.id });
/** What was tested, without the password itself. */
const about = (b: MailSettings & { password?: string }) => createHash("sha256").update(JSON.stringify([...SETTING_KEYS.map((k) => b[k]), b.password])).digest("hex");

/** Tries one login, before anything is saved. The proof comes back with the import, so "works" is never the browser's word. */
export async function testRow(user: CurrentUser, input: MailboxInput, test = testTyped): Promise<{ login: LoginResult; proof: string } | null> {
  const box = mailboxInput.parse(input);
  const tested = await test(user, null, box);
  if (!tested) return null;
  return { login: tested.result, proof: encrypt(JSON.stringify({ at: Date.now(), about: about({ ...box, username: box.username || box.address }), ...tested }), proofPlace(user)) };
}

const proofShape = z.object({ at: z.number(), about: z.string(), result: loginResult, quota: z.object({ used: z.number(), limit: z.number().nullable() }).nullable().optional() });
function readProof(user: CurrentUser, box: MailSettings & { password?: string }, proof: string | undefined): (Tested & { at: Date }) | null {
  if (!proof) return null;
  try {
    const p = proofShape.parse(JSON.parse(decrypt(proof, proofPlace(user))));
    return p.about === about(box) && Date.now() - p.at < PROOF_HOURS * 3_600_000 ? { result: p.result, quota: p.quota, at: new Date(p.at) } : null;
  } catch {
    return null;
  }
}

/* ---------- Saving ---------- */

const rowInput = z.object({
  target: z.union([z.object({ siteId: uuid }), z.object({ create: z.string().max(253) })]),
  /** It is saved already, and gets this password. */
  update: z.boolean(),
  box: mailboxInput,
  proof: z.string().max(5000).optional(),
});
export type ImportRow = Omit<z.input<typeof rowInput>, "box"> & { box: MailboxInput };
type Parsed = z.output<typeof rowInput>;

export interface ImportedSite { id: string | null; name: string; isNew: boolean; created: number; updated: number; /** Nothing was saved for it, and why. */ error?: string }
export interface Imported { sites: ImportedSite[]; created: number; updated: number; notSaved: number }

/** People of the site who may see passwords, and whoever brings them in. Owners see all of them anyway. */
async function firstAccess(tx: Tx, user: CurrentUser, siteId: string) {
  const may = await peopleWho(tx, user.workspace.id, "vault.reveal", siteId);
  const there = await tx.select({ userId: siteAccess.userId }).from(siteAccess).where(eq(siteAccess.siteId, siteId));
  const ids = may.filter((m) => there.some((t) => t.userId === m.id)).map((m) => m.id);
  return [...new Set([...ids, ...(user.isOwner ? [] : [user.id])])].map((userId) => ({ userId, teamId: null }));
}

async function updatePassword(tx: Tx, user: CurrentUser, { box, proof }: Parsed) {
  const [before] = await tx.select().from(siteMailboxes).where(and(visibleMailboxes(user), eq(siteMailboxes.address, box.address), isNull(siteMailboxes.archivedAt))).for("update");
  if (!before) throw new UserError(`${box.address} isn't there any more.`);
  const item = { type: "mailbox" as const, id: before.id };
  const [after] = await tx.update(siteMailboxes).set({ ...sealed(item, { password: box.password }), loginTestedAt: null, loginStatus: null, loginError: null, loginResult: null }).where(eq(siteMailboxes.id, before.id)).returning();
  const tested = readProof(user, { ...after!, password: box.password }, proof);
  if (tested) await recordLogin(tx, after!, tested, { now: tested.at, by: user.id });
  await logVault(tx, user, "edit", { ...item, name: box.address });
}

/** Everything of one site is saved together, or nothing of it. Another site isn't held up by that. */
export async function importMailboxes(user: CurrentUser, input: ImportRow[]): Promise<Imported> {
  authorize(user, "vault.manage");
  parseKey(process.env.VAULT_KEY);
  const rows = z.array(rowInput).min(1, "Nothing to import.").max(MAX_ROWS, `Import at most ${MAX_ROWS} mailboxes at a time.`).parse(input);
  if (rows.some((r) => !r.box.password)) throw new UserError("One of them has no password.");
  const groups = new Map<string, Parsed[]>();
  for (const r of rows) {
    const key = "siteId" in r.target ? r.target.siteId : `+${getDomain(r.target.create) ?? r.target.create}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: ImportedSite[] = [];
  for (const [key, list] of groups) {
    const create = key.startsWith("+") ? key.slice(1) : null;
    let name = create ?? "A site";
    try {
      out.push(await db.transaction(async (tx) => {
        const site = create
          ? await createSite(user, { name: create, domain: create, url: `https://${create}/`, clientId: null, sitemapUrl: null, externalId: null }, { tx })
          : (await tx.select().from(sites).where(and(eq(sites.id, key), siteScope(user), isNull(sites.archivedAt))))[0];
        if (!site) throw new UserError("Site not found.");
        name = site.name;
        const people = await firstAccess(tx, user, site.id);
        for (const row of list) {
          if (row.update) {
            await updatePassword(tx, user, row);
            continue;
          }
          const box = await insertMailbox(tx, user, site, row.box);
          const tested = readProof(user, { ...box, password: row.box.password }, row.proof);
          if (tested) await recordLogin(tx, box, tested, { now: tested.at });
          await giveItem(tx, user.workspace.id, { type: "mailbox", id: box.id }, people);
        }
        const updated = list.filter((r) => r.update).length;
        return { id: site.id, name: site.name, isNew: !!create, created: list.length - updated, updated };
      }));
    } catch (err) {
      // An error of the database can hold what was sent to it.
      if (!(err instanceof UserError)) console.error("[mailbox-import] the mailboxes of a site couldn't be saved");
      out.push({ id: create ? null : key, name, isNew: false, created: 0, updated: 0, error: err instanceof UserError ? err.message : "Something went wrong. Try these again." });
    }
  }
  const sum = (k: "created" | "updated") => out.reduce((n, s) => n + s[k], 0);
  const [created, updated] = [sum("created"), sum("updated")];
  const saved = out.filter((s) => !s.error);
  if (saved.length) {
    const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word === "mailbox" ? "es" : "s"}`;
    await logUserAction(db, user, { action: "mailbox.import", target: { type: "mailboxes", name: `${count(created + updated, "mailbox")} (${count(saved.length, "site")})` }, data: { added: created, newPasswords: updated, sites: saved.map((s) => s.name) } });
  }
  return { sites: out, created, updated, notSaved: rows.length - created - updated };
}
