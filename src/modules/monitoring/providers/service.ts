import { and, asc, desc, eq, isNotNull, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Executor } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { runHooks } from "@/core/modules/hooks";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { dnsLine } from "../dns-values";
import { emptyToNull, optionalHttpUrl } from "@/core/validation";
import { siteProviders } from "../schema";
import { hostOf, NO_MAIL, OWN_DNS, OWN_MAIL, providerUrl, tidyName, type ProviderKind, type ProviderNames } from "@/core/providers/providers";

export const PROVIDER_KINDS = ["registrar", "hosting", "dns", "email"] as const satisfies ProviderKind[];
export type ProviderRow = typeof siteProviders.$inferSelect;
type SiteRef = { registrableDomain: string; url: string };

export interface Provider {
  /** What we show: the name typed by hand, else the detected one. Null when nobody knows. */
  name: string | null;
  source: "auto" | "manual" | null;
  url: string | null;
  /** The detected name, also when a manual one wins. */
  detected: string | null;
}

/** The proxy hides the real host, so its name is not the host. */
export const behind = (proxy: string) => `Behind ${proxy}`;

/** Values detected for an address the site doesn't have any more don't count. */
export function effectiveProviders(row: ProviderRow | null, site: SiteRef): Record<ProviderKind, Provider> & { proxy: string | null; reseller: string | null } {
  const domain = row?.domain === site.registrableDomain ? row : null;
  const host = row?.host === new URL(site.url).hostname ? row : null;
  const proxy = host?.behindProxy ? host.hostingOrg : null;
  const pick = (manual: string | null | undefined, detected: string | null | undefined, url?: string | null): Provider => {
    const name = manual ?? detected ?? null;
    return {
      name, detected: detected ?? null, source: manual ? "manual" : detected ? "auto" : null,
      // The registry's link belongs to the registrar it named.
      url: (name && name === detected ? url : null) ?? providerUrl(name),
    };
  };
  return {
    registrar: pick(row?.registrarManual, domain?.registrar, domain?.registrarUrl),
    hosting: pick(row?.hostingManual, proxy ? behind(proxy) : host?.hostingOrg),
    dns: pick(row?.dnsManual, domain?.dnsProvider),
    email: pick(row?.emailManual, domain?.emailProvider),
    proxy,
    reseller: domain?.reseller ?? null,
  };
}

/** For finding the account that belongs to each. What nobody has an account for is left out. */
export function accountNames(row: ProviderRow | null, site: SiteRef): ProviderNames {
  const p = effectiveProviders(row, site);
  const real = (...names: (string | null | undefined)[]) => names.filter((n): n is string => !!n && ![OWN_DNS, OWN_MAIL, NO_MAIL].includes(n));
  return {
    // A domain that was bought through a reseller is managed there.
    registrar: p.registrar.source === "manual" ? real(p.registrar.name) : real(p.reseller, p.registrar.name),
    hosting: p.proxy && p.hosting.source === "auto" ? [] : real(p.hosting.name),
    dns: real(p.dns.name),
    email: real(p.email.name),
  };
}

/** The same for one site. */
export const listProviderNamesOf = async (user: CurrentUser, siteId: string): Promise<ProviderNames> =>
  (await listProviderNamesBySite(user, siteId))[0]?.names ?? { registrar: [], hosting: [], dns: [], email: [] };

/** Who runs what, for every site this person sees. */
export async function listProviderNamesBySite(user: CurrentUser, siteId?: string) {
  if (!can(user, "monitoring.read")) return [];
  const rows = await db
    .select({ id: sites.id, name: sites.name, domain: sites.domain, registrableDomain: sites.registrableDomain, url: sites.url, row: siteProviders })
    .from(sites)
    .leftJoin(siteProviders, eq(siteProviders.siteId, sites.id))
    .where(and(siteScope(user), siteId ? eq(sites.id, siteId) : isNull(sites.archivedAt)))
    .orderBy(asc(sites.name));
  return rows.map(({ id, name, domain, row, ...site }) => ({ id, name, domain, names: accountNames(row, site) }));
}

/** Where we pay for a domain. */
export interface Pay {
  at: string | null;
  login: string | null;
  url: string | null;
  notes: string | null;
}
export const payOf = (row: ProviderRow | null): Pay | null =>
  row && (row.payAt || row.payLogin || row.payUrl || row.payNotes) ? { at: row.payAt, login: row.payLogin, url: row.payUrl, notes: row.payNotes } : null;

/** For the alerts: they leave the system, so the login and the notes stay here. */
export interface RenewAt {
  registrar: string | null;
  registrarUrl: string | null;
  reseller: string | null;
  payAt: string | null;
  payUrl: string | null;
}

/** Where to renew a domain. Its sites can each have a row, and one of them may know where we pay. */
export async function renewAt(ex: Executor, site: { id: string; workspaceId: string; registrableDomain: string; url: string }): Promise<RenewAt> {
  const rows = await ex
    .select({ row: siteProviders })
    .from(siteProviders)
    .innerJoin(sites, eq(sites.id, siteProviders.siteId))
    .where(
      and(
        eq(sites.workspaceId, site.workspaceId), eq(sites.registrableDomain, site.registrableDomain), isNull(sites.archivedAt),
        or(eq(sites.id, site.id), isNotNull(siteProviders.payAt), isNotNull(siteProviders.payUrl)),
      ),
    )
    .orderBy(desc(eq(sites.id, site.id)), sites.domain);
  const own = rows.find((r) => r.row.siteId === site.id)?.row ?? null;
  const { registrar, reseller } = effectiveProviders(own, site);
  const pay = rows.find((r) => r.row.payAt || r.row.payUrl)?.row;
  return { registrar: registrar.name, registrarUrl: registrar.url, reseller, payAt: pay?.payAt ?? null, payUrl: pay?.payUrl ?? null };
}

/** Registrars and hosts of the sites this user sees, for the filters. */
export async function listProviderNames(user: CurrentUser) {
  authorize(user, "monitoring.read");
  const rows = await db
    .select({ row: siteProviders, registrableDomain: sites.registrableDomain, url: sites.url })
    .from(siteProviders)
    .innerJoin(sites, eq(sites.id, siteProviders.siteId))
    .where(and(siteScope(user), isNull(sites.archivedAt)));
  const all = rows.map(({ row, ...site }) => effectiveProviders(row, site));
  const names = (kind: ProviderKind) => [...new Set(all.flatMap((p) => p[kind].name ?? []))].sort((a, b) => a.localeCompare(b));
  return { registrars: names("registrar"), hosts: names("hosting") };
}

const MANAGE = "monitoring.renewals.manage";

export async function getSiteProviders(user: CurrentUser, siteId: string) {
  authorize(user, "monitoring.read", { siteId });
  const [found] = await db
    .select({ row: siteProviders, registrableDomain: sites.registrableDomain, url: sites.url })
    .from(sites)
    .leftJoin(siteProviders, eq(siteProviders.siteId, sites.id))
    .where(and(eq(sites.id, siteId), siteScope(user)));
  if (!found) throw new UserError("Site not found.");
  const { row, ...site } = found;
  const p = effectiveProviders(row, site);
  const domain = row?.domain === site.registrableDomain ? row : null;
  const host = row?.host === new URL(site.url).hostname ? row : null;
  // Which account we use is for the people who work with it.
  const seesNotes = can(user, MANAGE, { siteId });
  const item = (kind: ProviderKind, raw: string | null | undefined) => ({
    ...p[kind], kind, raw: raw || null, manual: row?.[`${kind}Manual`] ?? null, notes: seesNotes ? (row?.[`${kind}Notes`] ?? null) : null,
  });
  return {
    items: [
      item("registrar", [domain?.registrarRaw, domain?.registrarIanaId && `IANA ID ${domain.registrarIanaId}`].filter(Boolean).join(", ")),
      item("hosting", [host?.hostingRaw, host?.hostingAsn && `AS${host.hostingAsn}`, host?.hostingCountry, host?.hostingIp].filter(Boolean).join(", ")),
      item("dns", domain?.dnsRaw && dnsLine(domain.dnsRaw)),
      item("email", domain?.emailRaw && dnsLine(domain.emailRaw)),
    ],
    proxy: p.proxy,
    /** Who the addresses belong to on paper, when the host rents them. */
    network: host?.hostingRaw && !host.behindProxy && host.hostingOrg && hostOf({ org: host.hostingRaw, network: null, asn: host.hostingAsn, asName: null, country: null })?.name !== host.hostingOrg ? host.hostingRaw : null,
    reseller: domain?.reseller ? { name: domain.reseller, raw: domain.resellerRaw } : null,
    /** Null for people who don't work with it. */
    pay: seesNotes ? (payOf(row) ?? { at: null, login: null, url: null, notes: null }) : null,
    error: host?.error ?? null,
    checkedAt: row?.checkedAt ?? null,
  };
}

const input = z.object({
  name: z.preprocess(emptyToNull, z.string().trim().max(120).nullable()),
  /** Left out: stays as it is. */
  notes: z.preprocess((v) => (v === undefined ? v : emptyToNull(v)), z.string().trim().max(200).nullable().optional()),
});

/** The site's row, made when it isn't there yet. */
async function lockRow(tx: Executor, user: CurrentUser, siteId: string) {
  const [site] = await tx.select().from(sites).where(and(eq(sites.id, siteId), siteScope(user)));
  if (!site) throw new UserError("Site not found.");
  await tx
    .insert(siteProviders)
    .values({ siteId, workspaceId: user.workspace.id, domain: site.registrableDomain, host: new URL(site.url).hostname })
    .onConflictDoNothing();
  const [old] = await tx.select().from(siteProviders).where(eq(siteProviders.siteId, siteId)).for("update");
  return { site, old: old! };
}

/** An empty name goes back to the detected one. */
export async function saveManualProvider(user: CurrentUser, siteId: string, kind: ProviderKind, data: z.input<typeof input>) {
  authorize(user, MANAGE, { siteId });
  // Comes from the browser.
  if (!PROVIDER_KINDS.includes(kind)) throw new UserError("Unknown provider.");
  const { name: typed, notes: typedNotes } = input.parse(data);
  const name = typed ? tidyName(typed) : null;
  await db.transaction(async (tx) => {
    const { site, old } = await lockRow(tx, user, siteId);
    const notes = typedNotes === undefined ? old[`${kind}Notes`] : typedNotes || null;
    await tx.update(siteProviders).set({ [`${kind}Manual`]: name, [`${kind}Notes`]: notes }).where(eq(siteProviders.siteId, siteId));
    await logUserAction(tx, user, {
      action: "monitoring.manual_provider",
      target: { type: "site", id: siteId, name: site.domain },
      // The notes can hold a login name, so the log only says that they changed.
      data: { ...diff<Record<string, unknown>>({ [kind]: old[`${kind}Manual`] }, { [kind]: name }), ...(old[`${kind}Notes`] !== notes && { notesChanged: true }) },
    });
    await runHooks(tx, user.workspace.id, "providersKnown", site, accountNames({ ...old, [`${kind}Manual`]: name }, site));
  });
}

const line = (max: number) => z.preprocess(emptyToNull, z.string().trim().max(max).nullable()).transform((v) => v || null);
const payInput = z.object({
  at: line(120),
  login: line(200),
  url: optionalHttpUrl.refine((v) => !v || (!new URL(v).username && !new URL(v).password), "The link has a login in it. Remove that part.")
    // Telegram refuses a whole alert for a link that only works inside a network.
    .refine((v) => !v || /\.[a-z][a-z0-9-]+$/i.test(new URL(v).hostname), "Enter a link that opens from anywhere"),
  notes: line(1000),
});

/** Where we pay for the domain. The lookup never touches these. */
export async function saveWhereWePay(user: CurrentUser, siteId: string, data: z.input<typeof payInput>) {
  authorize(user, MANAGE, { siteId });
  const { at, login, url, notes } = payInput.parse(data);
  await db.transaction(async (tx) => {
    const { site, old } = await lockRow(tx, user, siteId);
    await tx.update(siteProviders).set({ payAt: at, payLogin: login, payUrl: url, payNotes: notes }).where(eq(siteProviders.siteId, siteId));
    await logUserAction(tx, user, {
      action: "monitoring.where_we_pay",
      target: { type: "site", id: siteId, name: site.domain },
      // Like above: who logs in there is not for the log.
      data: {
        ...diff<Record<string, unknown>>({ company: old.payAt, renewalLink: old.payUrl }, { company: at, renewalLink: url }),
        ...(old.payLogin !== login && { loginChanged: true }),
        ...(old.payNotes !== notes && { notesChanged: true }),
      },
    });
  });
}
