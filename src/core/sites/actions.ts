"use server";

import { after } from "next/server";
import { z } from "zod";
import { errorMessage, formFields, formJson, mutate, redirectWith, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { runJobNow } from "@/core/jobs/service";
import { can } from "@/core/permissions/can";
import { jobDefs } from "@/registry";
import type { Stage } from "./constants";
import type { Discovery } from "./discovery";
import { refreshIcon } from "./icons";
import { importSites, previewImport, type ImportRow } from "./import";
import { createSite, discoverForNewSite, rediscoverSite, setSiteArchived, setSiteStatus, updateSite, type SiteInput } from "./service";

const text = z.string().max(2000);
/** It came back through the browser, so check its shape before storing it. */
const discoverySchema: z.ZodType<Discovery | null> = z
  .object({
    at: z.iso.datetime(), reachable: z.boolean(), httpStatus: z.number().int().nullable(), url: text, finalHost: text.nullable(),
    title: text.nullable(), platform: z.enum(["wordpress", "other"]).nullable(), hasWoocommerce: z.boolean(),
    sitemapUrl: text.nullable(), domainExpiresAt: z.iso.datetime().nullable(), sslValidTo: z.iso.datetime().nullable(),
    warnings: z.array(text).max(20),
  })
  .nullable();

const readSite = (fd: FormData) =>
  ({
    ...formFields(fd),
    platform: fd.get("platform") || null,
    hasWoocommerce: fd.get("hasWoocommerce") === "on",
    links: formJson(fd, "links") ?? [],
    access: formJson(fd, "access") ?? [],
  }) as unknown as SiteInput; // Validated by `siteInput`.

export async function discoverAction(domain: string): Promise<{ error: string } | { domain: string; discovery: Discovery }> {
  try {
    return await discoverForNewSite(await requireUser(), String(domain));
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export async function createSiteAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const discovery = discoverySchema.parse(formJson(fd, "discovery"));
    const user = await requireUser();
    const site = await createSite(user, readSite(fd), { discovery, stage: String(fd.get("stage") || "live") as Stage });
    // Nobody has to wait for it. If it fails, the hourly job looks again.
    after(() => refreshIcon(site).catch((err) => console.error("site icon", err)));
    after(async () => {
      for (const job of jobDefs.values()) if (job.onNewSite && can(user, "core.jobs.run", { siteId: site.id })) await runJobNow(user, job.key, site.id).catch((err) => console.error("new site", job.key, (err as Error).message));
    });
    await redirectWith(`/sites/${site.id}`, "Site added. Its first check runs in a few minutes.");
  });
}

export async function updateSiteAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    await updateSite(await requireUser(), siteId, readSite(fd));
    await redirectWith(`/sites/${siteId}`, "Site saved.");
  });
}

export async function setSiteStatusAction(siteId: string, status: "active" | "paused") {
  return mutate(async () => setSiteStatus(await requireUser(), siteId, status === "active" ? "active" : "paused"));
}

export async function setSiteArchivedAction(siteId: string, archived: boolean) {
  return mutate(async () => setSiteArchived(await requireUser(), siteId, archived === true));
}

export async function rediscoverAction(siteId: string) {
  return mutate(async () => {
    await refreshIcon(await rediscoverSite(await requireUser(), siteId));
    return "Done. Nothing was changed: apply the findings from Edit.";
  });
}

export type PreviewRow = Pick<ImportRow, "line" | "status" | "message" | "domain" | "name" | "client">;

export async function previewImportAction(file: string): Promise<{ error: string } | { rows: PreviewRow[] }> {
  try {
    const rows = await previewImport(await requireUser(), String(file));
    return { rows: rows.map(({ line, status, message, domain, name, client }) => ({ line, status, message, domain, name, client })) };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export async function importAction(file: string) {
  return mutate(async () => {
    const n = await importSites(await requireUser(), String(file));
    return `Imported ${n} site${n === 1 ? "" : "s"}.`;
  });
}
