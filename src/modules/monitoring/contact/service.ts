import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { inPageThread } from "@/core/html/page-thread";
import { readOr } from "@/core/html/unreadable";
import { safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { uuid } from "@/core/validation";
import { problemPath } from "../paths";
import { readSnapshot } from "../problems";
import { contactProfiles, incidents, siteCheckSettings, snapshots } from "../schema";
import { idOf, type ContactData } from "./compare";
import type { contactLinks } from "./contact-links";
import { countryOf, readPhone, type extractContacts, readValue, type Found } from "./extract";
import { CONTACT_KINDS, KIND_WORDS, NO_VALUES, type ContactKind, type ContactSummary, type ContactValues } from "./kinds";
import { hasValues, judgeContacts, readProfile } from "./run";

const readLinks = inPageThread<typeof contactLinks>("contactLinks");
const readContacts = inPageThread<typeof extractContacts>("extractContacts");

const MAX_VALUES = 30;
const target = (s: { id: string; domain: string }) => ({ type: "site", id: s.id, name: s.domain });

async function siteOf(ex: Pick<Tx, "select">, user: CurrentUser, siteId: string) {
  const [site] = await ex.select({ id: sites.id, workspaceId: sites.workspaceId, domain: sites.domain, url: sites.url }).from(sites).where(and(eq(sites.id, uuid.parse(siteId)), siteScope(user)));
  if (!site) throw new UserError("Site not found.");
  return site;
}

/** For the Content tab and the settings. */
export async function getContactInfo(user: CurrentUser, siteId: string) {
  authorize(user, "monitoring.read", { siteId });
  await siteOf(db, user, siteId);
  const [profile, [seen], [open], [own]] = await Promise.all([
    readProfile(db, siteId),
    // `data` has every page.
    db.select({ summary: snapshots.summary, takenAt: snapshots.takenAt }).from(snapshots).where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, "contact"))),
    db.select({ id: incidents.id }).from(incidents).where(and(eq(incidents.siteId, siteId), eq(incidents.kind, "contact"), isNull(incidents.resolvedAt))),
    db.select({ on: siteCheckSettings.enabled }).from(siteCheckSettings).where(and(eq(siteCheckSettings.siteId, siteId), eq(siteCheckSettings.check, "contact"))),
  ]);
  return {
    /** Found on the site when it was added. Nobody has looked at it yet. */
    suggested: (profile && !hasValues(profile) && profile.suggested) || null,
    values: profile?.values ?? NO_VALUES, set: !!profile && hasValues(profile), off: own?.on === false,
    ignored: (profile?.ignored ?? []).map((id) => { const at = id.indexOf(":"); return { id, kind: id.slice(0, at) as ContactKind, value: id.slice(at + 1) }; }),
    seen: seen ? { ...(seen.summary as unknown as ContactSummary), takenAt: seen.takenAt } : null,
    pagesHref: open ? problemPath(siteId, open.id) : null,
    canEdit: can(user, "monitoring.settings", { siteId }),
  };
}
export type ContactInfo = Awaited<ReturnType<typeof getContactInfo>>;

const list = z.array(z.string().trim().min(1).max(300)).max(MAX_VALUES, `At most ${MAX_VALUES} of each`);
export const contactInput = z.object({ email: list, phone: list, whatsapp: list, address: list.max(1), social: list });

/** Written one way, so the same value isn't there twice. */
function clean(input: z.input<typeof contactInput>, host: string): ContactValues {
  const values = contactInput.parse(input);
  const known = values.phone.concat(values.whatsapp).map((v) => readPhone(v)?.key).find(Boolean);
  const country = countryOf(host);
  return Object.fromEntries(CONTACT_KINDS.map((kind) => {
    const read = values[kind].map((raw) => {
      const v = readValue(kind, raw, country);
      if (!v) throw new UserError(`"${raw}" doesn't look like ${kind === "email" || kind === "address" ? "an" : "a"} ${KIND_WORDS[kind].one}.${kind === "phone" || kind === "whatsapp" ? ` Write it with the country code, like ${known ? "the others" : "+44 …"}.` : ""}`);
      return v;
    });
    return [kind, [...new Map(read.map((v) => [v.key, v.value])).values()]];
  })) as ContactValues;
}

const columns = (v: ContactValues) => ({ emails: v.email, phones: v.phone, whatsapp: v.whatsapp, address: v.address[0] ?? "", social: v.social });

/** The pages were read already, so the answer is right without reading them again. */
async function judgeAgain(tx: Tx, site: { id: string; workspaceId: string }) {
  const last = await readSnapshot<ContactData, ContactSummary>(tx, site.id, "contact");
  if (last?.data.pages) await judgeContacts(tx, site, last.data, new Date(), last.takenAt);
  return !!last;
}

/** Returns whether the pages were read before. */
export async function saveContactInfo(user: CurrentUser, siteId: string, input: z.input<typeof contactInput>) {
  authorize(user, "monitoring.settings", { siteId });
  return db.transaction(async (tx) => {
    const site = await siteOf(tx, user, siteId);
    const next = clean(input, new URL(site.url).hostname);
    const old = await readProfile(tx, siteId);
    const set = { ...columns(next), suggested: null, updatedBy: user.id, updatedAt: new Date() };
    await tx.insert(contactProfiles).values({ siteId, workspaceId: site.workspaceId, ...set }).onConflictDoUpdate({ target: contactProfiles.siteId, set });
    await logUserAction(tx, user, { action: "monitoring.contact_info", target: target(site), data: diff({ ...(old?.values ?? NO_VALUES) }, { ...next }) });
    return judgeAgain(tx, site);
  });
}

async function change(user: CurrentUser, siteId: string, action: string, id: string, edit: (p: { values: ContactValues; ignored: string[] }, value: { kind: ContactKind; key: string }) => { values: ContactValues; ignored: string[] }) {
  authorize(user, "monitoring.settings", { siteId });
  const at = id.indexOf(":");
  const value = { kind: z.enum(CONTACT_KINDS).parse(id.slice(0, at)), key: id.slice(at + 1) };
  await db.transaction(async (tx) => {
    const site = await siteOf(tx, user, siteId);
    await tx.select({ id: contactProfiles.siteId }).from(contactProfiles).where(eq(contactProfiles.siteId, siteId)).for("update");
    const old = await readProfile(tx, siteId);
    if (!old) throw new UserError("Write down the right contact info first.");
    const next = edit(old, value);
    await tx.update(contactProfiles).set({ ...columns(next.values), ignored: next.ignored, updatedBy: user.id, updatedAt: new Date() }).where(eq(contactProfiles.siteId, siteId));
    await logUserAction(tx, user, { action, target: target(site), data: { value: value.key, ...diff({ ...old.values }, { ...next.values }) } });
    await judgeAgain(tx, site);
  });
}

/** An extra value that is fine: a partner's, or a second office. */
export const ignoreValue = (user: CurrentUser, siteId: string, id: string) =>
  change(user, siteId, "monitoring.contact_ignore", id, (p, v) => ({ ...p, ignored: [...new Set([...p.ignored, idOf(v)])].slice(-200) }));
export const stopIgnoring = (user: CurrentUser, siteId: string, id: string) =>
  change(user, siteId, "monitoring.contact_unignore", id, (p, v) => ({ ...p, ignored: p.ignored.filter((x) => x !== idOf(v)) }));

/** The pages were right: the value becomes one of the right ones, instead of `replace` when it is given. */
export async function acceptValue(user: CurrentUser, siteId: string, id: string, replace: string | null) {
  const last = await readSnapshot<ContactData, ContactSummary>(db, uuid.parse(siteId), "contact");
  const seen = last?.summary.mismatches.find((m) => idOf(m) === id);
  await change(user, siteId, "monitoring.contact_info", id, (p, v) => {
    if (!seen) throw new UserError("This value isn't on the site any more.");
    const old = p.values[v.kind].filter((x) => x !== replace);
    // A site has one address here.
    return { ...p, values: { ...p.values, [v.kind]: v.kind === "address" ? [seen.value] : [...old, seen.value].slice(-MAX_VALUES) } };
  });
}

export interface Suggested { values: ContactValues; pages: number }
export async function suggestContactInfo(user: CurrentUser, siteId: string, get: Fetcher = safeFetch): Promise<Suggested> {
  authorize(user, "monitoring.settings", { siteId });
  return findContactInfo((await siteOf(db, user, siteId)).url, get);
}

/** What the homepage and the contact pages say. A person looks at it before it counts. */
export async function findContactInfo(url: string, get: Fetcher): Promise<Suggested> {
  const home = await get(url, { timeoutMs: 15_000 }).catch(() => null);
  if (!home || home.status >= 400) throw new UserError("The homepage doesn't answer us now. Write the values by hand.");
  const more = await Promise.all((await readOr(readLinks(home.body, home.url), [])).slice(0, 4).map((page) => get(page, { timeoutMs: 15_000 }).catch(() => null)));
  const country = countryOf(new URL(url).hostname);
  const count = new Map<string, { v: Found; n: number }>();
  const pages = (await Promise.all([home, ...more].flatMap((p, i) => (p && (!i || p.status < 300) ? [readOr(readContacts(p.body, country), null)] : [])))).filter((found) => found !== null);
  if (!pages.length) throw new UserError("We couldn't read the pages. Write the values by hand.");
  for (const found of pages) for (const v of found) count.set(idOf(v), { v, n: (count.get(idOf(v))?.n ?? 0) + 1 });
  // On the most pages first.
  const all = [...count.values()].sort((a, b) => b.n - a.n).map((x) => x.v);
  return { values: Object.fromEntries(CONTACT_KINDS.map((kind) => [kind, all.filter((v) => v.kind === kind).slice(0, kind === "address" ? 1 : 10).map((v) => v.value)])) as ContactValues, pages: pages.length };
}
