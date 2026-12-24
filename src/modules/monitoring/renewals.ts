import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { clients } from "@/core/clients/schema";
import { db, type Executor } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { authorize, authorizeEverywhere, can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { getSettings } from "@/core/settings/service";
import { siteAccess, sites } from "@/core/sites/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { emptyToNull, optionalUuid } from "@/core/validation";
import type { MonitoringSettings } from "./config";
import { applyExpiry, clearExpiry, daysLeft, effectiveExpiry, renewalItem, type ExpirySource } from "./expiry";
import type { DnsData } from "./hourly/dns-records";
import { effectiveProviders, payOf, type Provider } from "./providers/service";
import { baselines, domainInfo, renewals, siteCheckSettings, siteProviders, snapshots, sslInfo } from "./schema";

export const RENEWAL_KINDS = ["hosting", "theme_license", "email", "other"] as const;
export const ROW_KINDS = ["domain", "ssl", ...RENEWAL_KINDS] as const;
export type RowKind = (typeof ROW_KINDS)[number];

/* ---------- Upcoming renewals ---------- */

export interface RenewalFilters {
  kind?: RowKind;
  clientId?: string;
  ownerId?: string;
  registrar?: string;
}

export interface RenewalRow {
  key: string;
  kind: RowKind;
  name: string;
  /** Set for manual renewals. */
  renewalId?: string;
  canManage: boolean;
  site: { id: string; name: string; domain: string } | null;
  client: string | null;
  clientId: string | null;
  owner: string | null;
  /** Who the owner filter finds it under: its owner, or everyone on the site. Empty for clients. */
  ownerIds: string[];
  cost: string | null;
  /** Where to renew a domain. */
  registrar: Provider | null;
  reseller: string | null;
  /** Only for people who manage the renewals of the site. */
  pay: { at: string | null; url: string | null } | null;
  expiresAt: Date | null;
  daysLeft: number | null;
  source: ExpirySource | "certificate" | null;
  error: string | null;
}

/** Domains, certificates and manual renewals in one list, the nearest date first. */
export async function listRenewals(user: CurrentUser, f: RenewalFilters = {}, now = new Date()): Promise<RenewalRow[]> {
  authorize(user, "monitoring.read");
  const seesPeople = canEverywhere(user, "core.sites.internal");
  const ownerId = seesPeople ? f.ownerId : undefined;
  const siteRows = await db
    .select({
      site: { id: sites.id, name: sites.name, domain: sites.domain }, registrable: sites.registrableDomain, url: sites.url, client: clients.name, clientId: sites.clientId,
      expiresAt: domainInfo.expiresAt, manualExpiresAt: domainInfo.manualExpiresAt, source: domainInfo.source, error: domainInfo.error,
      infoDomain: domainInfo.domain, providers: siteProviders, validTo: sslInfo.validTo, sslError: sslInfo.error,
    })
    .from(sites)
    .leftJoin(clients, eq(clients.id, sites.clientId))
    .leftJoin(domainInfo, eq(domainInfo.siteId, sites.id))
    .leftJoin(sslInfo, eq(sslInfo.siteId, sites.id))
    .leftJoin(siteProviders, eq(siteProviders.siteId, sites.id))
    .where(
      and(
        siteScope(user),
        isNull(sites.archivedAt),
        f.clientId ? eq(sites.clientId, f.clientId) : undefined,
        ownerId ? inArray(sites.id, db.select({ id: siteAccess.siteId }).from(siteAccess).where(eq(siteAccess.userId, ownerId))) : undefined,
      ),
    )
    .orderBy(asc(sites.domain));
  const off = siteRows.length
    ? await db
        .select({ siteId: siteCheckSettings.siteId, check: siteCheckSettings.check })
        .from(siteCheckSettings)
        .where(and(inArray(siteCheckSettings.siteId, siteRows.map((s) => s.site.id)), eq(siteCheckSettings.enabled, false)))
    : [];
  const team = seesPeople && siteRows.length
    ? await db.select({ siteId: siteAccess.siteId, userId: siteAccess.userId }).from(siteAccess).where(eq(siteAccess.workspaceId, user.workspace.id))
    : [];
  const about = (s: (typeof siteRows)[number]) => ({ site: s.site, client: s.client, clientId: s.clientId, ownerIds: team.filter((a) => a.siteId === s.site.id).map((a) => a.userId) });
  const isOn = (siteId: string, check: string) => !off.some((o) => o.siteId === siteId && o.check === check);
  const base = { canManage: false, owner: null, cost: null, registrar: null, reseller: null, pay: null };
  const row = (r: Omit<RenewalRow, "daysLeft">): RenewalRow => ({ ...r, daysLeft: r.expiresAt && daysLeft(r.expiresAt, now) });

  const out: RenewalRow[] = [];
  // Subdomains of one domain have one expiry date. The main site stands for them.
  const domains = new Map<string, (typeof siteRows)[number]>();
  for (const s of siteRows) {
    if (isOn(s.site.id, "domain") && (!domains.has(s.registrable) || s.site.domain === s.registrable)) domains.set(s.registrable, s);
    if (isOn(s.site.id, "ssl") && s.url.startsWith("https:")) {
      out.push(row({ ...base, key: `ssl:${s.site.id}`, kind: "ssl", name: new URL(s.url).hostname, ...about(s), expiresAt: s.validTo, source: s.validTo && "certificate", error: s.sslError }));
    }
  }
  for (const [name, s] of domains) {
    const info = s.infoDomain === name ? effectiveExpiry(s) : null;
    const { registrar, reseller } = effectiveProviders(s.providers, { registrableDomain: name, url: s.url });
    // Any site of the domain can hold it.
    const paid = [s, ...siteRows.filter((o) => o.registrable === name)].find((o) => (o.providers?.payAt || o.providers?.payUrl) && mayManage(user, o.site.id));
    const pay = paid ? payOf(paid.providers) : null;
    out.push(row({ ...base, registrar, reseller, pay: pay && { at: pay.at, url: pay.url }, key: `domain:${name}`, kind: "domain", name, ...about(s), expiresAt: info?.expiresAt ?? null, source: info?.source ?? null, error: s.infoDomain === name ? s.error : null }));
  }

  const manual = await db
    .select({
      renewal: renewals, site: { id: sites.id, name: sites.name, domain: sites.domain }, client: clients.name, clientId: sites.clientId, ownerName: users.name, ownerEmail: users.email,
    })
    .from(renewals)
    .leftJoin(sites, eq(sites.id, renewals.siteId))
    .leftJoin(clients, eq(clients.id, sites.clientId))
    .leftJoin(users, eq(users.id, renewals.ownerId))
    .where(
      and(
        eq(renewals.workspaceId, user.workspace.id),
        isNull(renewals.archivedAt),
        isNull(sites.archivedAt),
        user.siteScope === "all" ? or(isNull(renewals.siteId), siteScope(user)) : siteScope(user),
        f.clientId ? eq(sites.clientId, f.clientId) : undefined,
        ownerId ? eq(renewals.ownerId, ownerId) : undefined,
      ),
    );
  for (const { renewal: r, site, client, clientId, ownerName, ownerEmail } of manual) {
    // What we pay and who takes care of it is not for clients.
    const internal = site ? can(user, "core.sites.internal", { siteId: site.id }) : seesPeople;
    out.push(row({
      key: `renewal:${r.id}`, renewalId: r.id, kind: r.kind, name: r.name, site, client, clientId, ownerIds: seesPeople && r.ownerId ? [r.ownerId] : [],
      canManage: mayManage(user, r.siteId),
      owner: internal ? ownerName || ownerEmail : null,
      cost: internal && r.cost ? `${r.cost} ${r.currency ?? ""}`.trim() : null,
      expiresAt: r.renewsAt, source: "manual", error: null, registrar: null, reseller: null, pay: null,
    }));
  }
  return out
    .filter((r) => (!f.kind || r.kind === f.kind) && (!f.registrar || r.registrar?.name === f.registrar))
    .sort((a, b) => (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity) || a.name.localeCompare(b.name));
}

/** Dates of the manual renewals that belong to a site, for "what expires next". */
export async function listSiteDates(user: CurrentUser, siteId?: string) {
  authorize(user, "monitoring.read");
  return db
    .select({ siteId: sites.id, kind: renewals.kind, name: renewals.name, expiresAt: renewals.renewsAt })
    .from(renewals)
    .innerJoin(sites, eq(sites.id, renewals.siteId))
    .where(and(eq(renewals.workspaceId, user.workspace.id), isNull(renewals.archivedAt), siteScope(user), siteId ? eq(sites.id, siteId) : isNull(sites.archivedAt)));
}

/* ---------- Manual renewals ---------- */

const MANAGE = "monitoring.renewals.manage";
const mayManage = (user: CurrentUser, siteId: string | null) => (siteId ? can(user, MANAGE, { siteId }) : canEverywhere(user, MANAGE));

/** From `<input type="date">`. Stored as midnight UTC. */
const day = z.iso.date("Enter a date").transform((d) => new Date(`${d}T00:00:00Z`));

export const renewalInput = z.object({
  kind: z.enum(RENEWAL_KINDS),
  name: z.string().trim().min(1, "Enter a name").max(120),
  renewsAt: day,
  cost: z.preprocess(emptyToNull, z.string().trim().regex(/^\d{1,10}(\.\d{1,2})?$/, "Enter a number like 49.90").nullable()),
  currency: z.preprocess(emptyToNull, z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter code like USD").nullable()),
  ownerId: optionalUuid,
  siteId: optionalUuid,
  notes: z.string().trim().max(5000).default(""),
});

async function findRenewal(ex: Executor, user: CurrentUser, id: string) {
  const [row] = await ex
    .select()
    .from(renewals)
    .where(and(eq(renewals.id, id), eq(renewals.workspaceId, user.workspace.id), isNull(renewals.archivedAt)));
  // Same answer for "doesn't exist" and "not yours".
  if (!row || !mayManage(user, row.siteId)) throw new UserError("Renewal not found.");
  return row;
}

export async function getRenewal(user: CurrentUser, id: string) {
  authorize(user, MANAGE);
  return findRenewal(db, user, id);
}

/** Choices for the form. */
export async function renewalOptions(user: CurrentUser) {
  authorize(user, MANAGE);
  const [siteList, people] = await Promise.all([
    db.select({ id: sites.id, name: sites.name, domain: sites.domain }).from(sites).where(and(siteScope(user), isNull(sites.archivedAt))).orderBy(asc(sites.name)),
    canEverywhere(user, "core.sites.internal") ? listPeople(user) : [],
  ]);
  return { sites: siteList, people, needsSite: !canEverywhere(user, MANAGE) };
}

/** Members of the workspace, for the owner choices and filter. */
export async function listPeople(user: CurrentUser) {
  authorizeEverywhere(user, "core.sites.internal");
  return db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, user.workspace.id), eq(workspaceMembers.status, "active")))
    .orderBy(asc(users.email));
}

const describe = (r: Pick<typeof renewals.$inferSelect, "kind" | "name" | "renewsAt" | "cost" | "currency" | "ownerId" | "siteId" | "notes">) => ({
  kind: r.kind, name: r.name, renewsAt: r.renewsAt.toISOString().slice(0, 10), cost: r.cost === null ? null : Number(r.cost),
  currency: r.currency, ownerId: r.ownerId, siteId: r.siteId, notes: r.notes,
});

export async function saveRenewal(user: CurrentUser, id: string | null, input: z.input<typeof renewalInput>) {
  authorize(user, MANAGE);
  const data = renewalInput.parse(input);
  const workspaceId = user.workspace.id;
  if (!mayManage(user, data.siteId)) throw data.siteId ? new ForbiddenError() : new UserError("Choose a site.");
  return db.transaction(async (tx) => {
    const old = id ? await findRenewal(tx, user, id) : null;
    // Hidden from this person, so the form didn't send it.
    if (old && !canEverywhere(user, "core.sites.internal")) data.ownerId = old.ownerId;
    if (data.siteId) {
      const [site] = await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.id, data.siteId), siteScope(user)));
      if (!site) throw new UserError("Site not found.");
    }
    if (data.ownerId && data.ownerId !== old?.ownerId) {
      const [member] = await tx
        .select({ id: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, data.ownerId)));
      if (!member) throw new UserError("The owner is not a member.");
    }
    const [row] = old
      ? await tx.update(renewals).set(data).where(eq(renewals.id, old.id)).returning()
      : await tx.insert(renewals).values({ ...data, workspaceId }).returning();
    // A corrected date isn't a renewal, so the alerts start fresh from it.
    if (old && (old.renewsAt.getTime() !== data.renewsAt.getTime() || old.siteId !== data.siteId)) {
      await clearExpiry(tx, renewalItem(old, []), new Date());
    }
    await logUserAction(tx, user, {
      action: old ? "renewal.update" : "renewal.create",
      target: { type: "renewal", id: row!.id, name: row!.name },
      data: old ? diff<Record<string, unknown>>(describe(old), describe(row!)) : undefined,
    });
    return row!;
  });
}

/** Moves the date forward and tells everyone at once. */
export async function markRenewed(user: CurrentUser, id: string, date: string, now = new Date()) {
  authorize(user, MANAGE);
  const renewsAt = day.parse(date);
  const { expiryDays } = await getSettings<MonitoringSettings>(db, user.workspace.id, "monitoring");
  await db.transaction(async (tx) => {
    const old = await findRenewal(tx, user, id);
    if (renewsAt <= old.renewsAt) throw new UserError("The new date must be after the current one.");
    // In case the hourly job hasn't seen the old date yet.
    await applyExpiry(tx, renewalItem(old, []), now);
    const [row] = await tx.update(renewals).set({ renewsAt }).where(eq(renewals.id, id)).returning();
    await applyExpiry(tx, renewalItem(row!, expiryDays), now);
    await logUserAction(tx, user, {
      action: "renewal.renew",
      target: { type: "renewal", id, name: old.name },
      data: diff<Record<string, unknown>>(describe(old), describe(row!)),
    });
  });
}

/** Soft delete: it leaves the lists and stops its alerts. */
export async function archiveRenewal(user: CurrentUser, id: string) {
  authorize(user, MANAGE);
  await db.transaction(async (tx) => {
    const old = await findRenewal(tx, user, id);
    const now = new Date();
    await tx.update(renewals).set({ archivedAt: now }).where(eq(renewals.id, id));
    await clearExpiry(tx, renewalItem(old, []), now);
    await logUserAction(tx, user, { action: "renewal.archive", target: { type: "renewal", id, name: old.name } });
  });
}

/* ---------- One site ---------- */

export async function getSiteRenewals(user: CurrentUser, siteId: string) {
  authorize(user, "monitoring.read", { siteId });
  const [site] = await db.select({ registrable: sites.registrableDomain, domain: sites.domain }).from(sites).where(and(eq(sites.id, siteId), siteScope(user)));
  if (!site) throw new UserError("Site not found.");
  const [[info], [ssl], [base], [seen], all] = await Promise.all([
    // Without `raw`: it holds registration data nobody needs to see here.
    db
      .select({
        domain: domainInfo.domain, expiresAt: domainInfo.expiresAt, manualExpiresAt: domainInfo.manualExpiresAt, source: domainInfo.source,
        statuses: domainInfo.statuses, transferLocked: domainInfo.transferLocked, nameservers: domainInfo.nameservers,
        checkedAt: domainInfo.checkedAt, error: domainInfo.error,
      })
      .from(domainInfo)
      .where(eq(domainInfo.siteId, siteId)),
    db.select().from(sslInfo).where(eq(sslInfo.siteId, siteId)),
    db.select().from(baselines).where(and(eq(baselines.siteId, siteId), eq(baselines.kind, "dns"))),
    db.select().from(snapshots).where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, "dns"))),
    listRenewals(user),
  ]);
  const domain = info?.domain === site.registrable ? info : null;
  const now = new Date();
  const expiry = effectiveExpiry(domain);
  return {
    registrable: site.registrable,
    domain,
    expiry: expiry && { ...expiry, daysLeft: daysLeft(expiry.expiresAt, now) },
    ssl: ssl ? { ...ssl, daysLeft: ssl.validTo && daysLeft(ssl.validTo, now) } : null,
    dns: { normal: (base?.data ?? null) as DnsData | null, setAt: base?.setAt ?? null, seen: (seen?.data ?? null) as DnsData | null },
    renewals: all.filter((r) => r.renewalId && r.site?.id === siteId),
  };
}

/** Empty removes it. */
export async function saveManualExpiry(user: CurrentUser, siteId: string, date: string) {
  authorize(user, MANAGE, { siteId });
  const manualExpiresAt = date ? day.parse(date) : null;
  await db.transaction(async (tx) => {
    const [site] = await tx.select().from(sites).where(and(eq(sites.id, siteId), siteScope(user)));
    if (!site) throw new UserError("Site not found.");
    const [old] = await tx.select().from(domainInfo).where(eq(domainInfo.siteId, siteId));
    if (old && old.domain !== site.registrableDomain) throw new UserError("The domain of this site changed. Refresh the domain data first.");
    const [row] = await tx
      .insert(domainInfo)
      .values({ siteId, workspaceId: user.workspace.id, domain: site.registrableDomain, manualExpiresAt })
      .onConflictDoUpdate({ target: domainInfo.siteId, set: { manualExpiresAt } })
      .returning();
    // A corrected manual date isn't a renewal, unless it moves forward from an expired one.
    const before = effectiveExpiry(old);
    const after = effectiveExpiry(row);
    const now = new Date();
    if (before?.source === "manual" && !(after && before.expiresAt <= now && after.expiresAt > before.expiresAt)) {
      await clearExpiry(tx, { workspaceId: user.workspace.id, kind: "domain", id: site.registrableDomain, siteId }, now);
    }
    await logUserAction(tx, user, {
      action: "monitoring.manual_expiry",
      target: { type: "site", id: siteId, name: site.domain },
      data: diff<Record<string, unknown>>({ date: old?.manualExpiresAt ?? null }, { date: manualExpiresAt }),
    });
  });
}
