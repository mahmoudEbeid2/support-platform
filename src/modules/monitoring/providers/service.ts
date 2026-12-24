import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { emptyToNull } from "@/core/validation";
import { siteProviders } from "../schema";
import { providerUrl, tidyName, type ProviderKind } from "./providers";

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
export function effectiveProviders(row: ProviderRow | null, site: SiteRef): Record<ProviderKind, Provider> & { proxy: string | null } {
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
  };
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
      item("dns", domain?.dnsRaw && [...new Set(domain.dnsRaw)].join(", ")),
      item("email", domain?.emailRaw && [...new Set(domain.emailRaw)].join(", ")),
    ],
    proxy: p.proxy,
    error: host?.error ?? null,
    checkedAt: row?.checkedAt ?? null,
  };
}

const input = z.object({
  name: z.preprocess(emptyToNull, z.string().trim().max(120).nullable()),
  notes: z.preprocess(emptyToNull, z.string().trim().max(200).nullable()),
});

/** An empty name goes back to the detected one. */
export async function saveManualProvider(user: CurrentUser, siteId: string, kind: ProviderKind, data: z.input<typeof input>) {
  authorize(user, MANAGE, { siteId });
  // Comes from the browser.
  if (!PROVIDER_KINDS.includes(kind)) throw new UserError("Unknown provider.");
  const { name: typed, notes: typedNotes } = input.parse(data);
  const name = typed ? tidyName(typed) : null;
  const notes = typedNotes || null;
  await db.transaction(async (tx) => {
    const [site] = await tx.select().from(sites).where(and(eq(sites.id, siteId), siteScope(user)));
    if (!site) throw new UserError("Site not found.");
    await tx
      .insert(siteProviders)
      .values({ siteId, workspaceId: user.workspace.id, domain: site.registrableDomain, host: new URL(site.url).hostname })
      .onConflictDoNothing();
    const [old] = await tx.select().from(siteProviders).where(eq(siteProviders.siteId, siteId)).for("update");
    await tx.update(siteProviders).set({ [`${kind}Manual`]: name, [`${kind}Notes`]: notes }).where(eq(siteProviders.siteId, siteId));
    await logUserAction(tx, user, {
      action: "monitoring.manual_provider",
      target: { type: "site", id: siteId, name: site.domain },
      // The notes can hold a login name, so the log only says that they changed.
      data: { ...diff<Record<string, unknown>>({ [kind]: old![`${kind}Manual`] }, { [kind]: name }), ...(old![`${kind}Notes`] !== notes && { notesChanged: true }) },
    });
  });
}
