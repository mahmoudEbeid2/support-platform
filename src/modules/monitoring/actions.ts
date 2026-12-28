"use server";

import { formFields, mutate, redirectWith, type FormState } from "@/core/actions";
import { confirmedNow } from "@/core/auth/confirm-cookie";
import { db } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { isPublicIp } from "@/core/http/safe-fetch";
import { saveGlobalpingToken } from "@/core/settings/sending";
import { requireUser } from "@/core/auth/session";
import { getSettings, updateModuleSettings } from "@/core/settings/service";
import { uuid } from "@/core/validation";
import { isIP } from "node:net";
import type { z } from "zod";
import type { MonitoringSettings } from "./config";
import { parseResolvers } from "./spread/resolvers";
import { archiveRenewal, markRenewed, saveManualExpiry, saveRenewal, type renewalInput } from "./renewals";
import { saveManualProvider, saveWhereWePay } from "./providers/service";
import { SETTING_KEYS } from "./checks/meta";
import { acceptChange, acceptPageSize, markFalseAlarm, resetSiteCheck, saveSiteChecks, undoFalseAlarm, type SiteChecksInput } from "./service";

const lines = (v: FormDataEntryValue | null) => String(v ?? "").split(/[\s,;]+/).filter(Boolean);

export async function saveMonitoringSettingsAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    const { externalCheck, reachProvider } = await getSettings<MonitoringSettings>(db, user.workspace.id, "monitoring");
    const dnsResolvers = parseResolvers(String(fd.get("dnsResolvers") ?? ""));
    const own = dnsResolvers.find((r) => isIP(r.ip) && !isPublicIp(r.ip));
    if (own) throw new UserError(`${own.ip} isn't on the public internet.`);
    await updateModuleSettings(user, "monitoring", {
      // An Owner decides about these two, see below.
      externalCheck, reachProvider, dnsResolvers,
      timeoutSeconds: fd.get("timeoutSeconds"),
      slowSeconds: fd.get("slowSeconds"),
      pageSizeDropPercent: fd.get("pageSizeDropPercent"),
      wooDropPercent: fd.get("wooDropPercent"),
      wooMinDrop: fd.get("wooMinDrop"),
      manyPagesPercent: fd.get("manyPagesPercent"),
      sitemapSample: fd.get("sitemapSample"),
      blockedAlertMinutes: fd.get("blockedAlertMinutes"),
      retries: fd.get("retries"),
      concurrency: fd.get("concurrency"),
      expiryDays: lines(fd.get("expiryDays")),
      controlUrls: lines(fd.get("controlUrls")),
      scoreCritical: fd.get("scoreCritical"),
      scoreWarning: fd.get("scoreWarning"),
    });
  });
}

/** It tells another service which sites we look after, so only an Owner turns it on. */
export async function saveCountriesAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    if (!user.isOwner) throw new ForbiddenError("Only an Owner can change this.");
    if (fd.get("secret")) await saveGlobalpingToken(user, fd.get("secret"), await confirmedNow(user));
    const now = await getSettings<MonitoringSettings>(db, user.workspace.id, "monitoring");
    await updateModuleSettings(user, "monitoring", { ...now, externalCheck: fd.get("externalCheck") === "on", reachProvider: fd.get("reachProvider") });
  });
}

export async function saveSiteChecksAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    const enabled = (check: string) => fd.get(`enabled.${check}`) === "on";
    const input: SiteChecksInput = {
      dns: { enabled: enabled("dns") },
      http: { enabled: enabled("http"), config: { timeoutSeconds: fd.get("timeoutSeconds") } },
      wp_error: { enabled: enabled("wp_error") },
      redirect: { enabled: enabled("redirect"), config: { allowedHosts: lines(fd.get("allowedHosts")) } },
      must_contain: { enabled: enabled("must_contain"), config: { text: String(fd.get("text") ?? "") } },
      slow: { enabled: enabled("slow"), config: { slowSeconds: fd.get("slowSeconds") } },
      page_size: { enabled: enabled("page_size"), config: { pageSizeDropPercent: fd.get("pageSizeDropPercent") } },
      domain: { enabled: enabled("domain") },
      dns_records: { enabled: enabled("dns_records") },
      ssl: { enabled: enabled("ssl") },
      sitemap: { enabled: enabled("sitemap"), config: { manyPagesPercent: fd.get("manyPagesPercent"), sitemapSample: fd.get("sitemapSample") } },
      woo: { enabled: enabled("woo"), config: { wooDropPercent: fd.get("wooDropPercent"), wooMinDrop: fd.get("wooMinDrop") } },
      noindex: { enabled: enabled("noindex") },
      contact: { enabled: enabled("contact") },
    };
    await saveSiteChecks(await requireUser(), siteId, input);
    return "Saved. The next run uses it.";
  });
}

export async function resetSiteCheckAction(siteId: string, key: string) {
  return mutate(async () => {
    const known = SETTING_KEYS.find((k) => k === key);
    if (!known) throw new UserError("This check doesn't exist.");
    await resetSiteCheck(await requireUser(), siteId, known);
    return "Back to the default. The next run uses it.";
  });
}

export async function markFalseAlarmAction(incidentId: string) {
  return mutate(async () => {
    await markFalseAlarm(await requireUser(), uuid.parse(incidentId));
    return "Marked as a false alarm. It doesn't count as downtime any more.";
  });
}

export async function undoFalseAlarmAction(incidentId: string) {
  return mutate(async () => {
    await undoFalseAlarm(await requireUser(), uuid.parse(incidentId));
    return "Undone. It counts as downtime again.";
  });
}

export async function acceptPageSizeAction(siteId: string) {
  return mutate(async () => {
    await acceptPageSize(await requireUser(), siteId);
    return "Done. The next run closes the warning.";
  });
}

export async function acceptChangeAction(siteId: string, kind: Parameters<typeof acceptChange>[2]) {
  return mutate(async () => {
    await acceptChange(await requireUser(), siteId, kind);
    return "Done. This is the normal state now.";
  });
}

export async function saveManualExpiryAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => saveManualExpiry(await requireUser(), siteId, String(fd.get("date") ?? "")));
}

export async function saveManualProviderAction(siteId: string, kind: Parameters<typeof saveManualProvider>[2], _: FormState, fd: FormData) {
  return mutate(async () => saveManualProvider(await requireUser(), siteId, kind, { name: fd.get("name"), notes: fd.has("notes") ? fd.get("notes") : undefined }));
}

export async function saveWhereWePayAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => saveWhereWePay(await requireUser(), siteId, formFields(fd) as Parameters<typeof saveWhereWePay>[2]));
}

export async function saveRenewalAction(id: string | null, _: FormState, fd: FormData) {
  return mutate(async () => {
    await saveRenewal(await requireUser(), id, formFields(fd) as z.input<typeof renewalInput>);
    await redirectWith("/renewals", id ? "Renewal saved." : "Renewal added.");
  });
}

export async function markRenewedAction(id: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    await markRenewed(await requireUser(), id, String(fd.get("date") ?? ""));
    await redirectWith("/renewals", "Marked as renewed.");
  });
}

export async function archiveRenewalAction(id: string) {
  return mutate(async () => {
    await archiveRenewal(await requireUser(), id);
    await redirectWith("/renewals", "Renewal removed.");
  });
}
