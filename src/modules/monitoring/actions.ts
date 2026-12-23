"use server";

import { mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { updateModuleSettings } from "@/core/settings/service";
import { acceptPageSize, saveSiteChecks, type SiteChecksInput } from "./service";

const lines = (v: FormDataEntryValue | null) => String(v ?? "").split(/[\s,;]+/).filter(Boolean);

export async function saveMonitoringSettingsAction(_: FormState, fd: FormData) {
  return mutate(async () =>
    updateModuleSettings(await requireUser(), "monitoring", {
      timeoutSeconds: fd.get("timeoutSeconds"),
      slowSeconds: fd.get("slowSeconds"),
      pageSizeDropPercent: fd.get("pageSizeDropPercent"),
      blockedAlertMinutes: fd.get("blockedAlertMinutes"),
      retries: fd.get("retries"),
      concurrency: fd.get("concurrency"),
      controlUrls: lines(fd.get("controlUrls")),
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
