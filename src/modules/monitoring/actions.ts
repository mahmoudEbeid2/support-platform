"use server";

import { formFields, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { updateModuleSettings } from "@/core/settings/service";
import type { z } from "zod";
import { redirect } from "next/navigation";
import { archiveRenewal, markRenewed, saveManualExpiry, saveRenewal, type renewalInput } from "./renewals";
import { saveManualProvider } from "./providers/service";
import { acceptChange, acceptPageSize, saveSiteChecks, type SiteChecksInput } from "./service";

const lines = (v: FormDataEntryValue | null) => String(v ?? "").split(/[\s,;]+/).filter(Boolean);

export async function saveMonitoringSettingsAction(_: FormState, fd: FormData) {
  return mutate(async () =>
    updateModuleSettings(await requireUser(), "monitoring", {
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
      scoreDown: fd.get("scoreDown"),
      scoreWarning: fd.get("scoreWarning"),
      scoreExpiring: fd.get("scoreExpiring"),
      scoreExpired: fd.get("scoreExpired"),
    }),
  );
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
    };
    await saveSiteChecks(await requireUser(), siteId, input);
    return "Saved. The next run uses it.";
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
  return mutate(async () => saveManualProvider(await requireUser(), siteId, kind, { name: fd.get("name"), notes: fd.get("notes") }));
}

export async function saveRenewalAction(id: string | null, _: FormState, fd: FormData) {
  return mutate(async () => {
    await saveRenewal(await requireUser(), id, formFields(fd) as z.input<typeof renewalInput>);
    redirect("/renewals");
  });
}

export async function markRenewedAction(id: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    await markRenewed(await requireUser(), id, String(fd.get("date") ?? ""));
    redirect("/renewals");
  });
}

export async function archiveRenewalAction(id: string) {
  return mutate(async () => {
    await archiveRenewal(await requireUser(), id);
    redirect("/renewals");
  });
}
