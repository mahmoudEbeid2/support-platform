"use server";

import { after } from "next/server";
import { z } from "zod";
import { errorMessage, formFields, formJson, mutate, redirectWith, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import type { Stage } from "./constants";
import { requestDeletion } from "./deletion/service";
import type { Discovery } from "./discovery";
import { importSites, previewImport, type ImportRow } from "./import";
import { enqueueSoon, hideOnboarding, refreshSiteData, retryPart } from "./onboarding/service";
import { createSite, renameSite, setSiteArchived, setSitePeople, setSiteStatus, updateSite, type SiteInput } from "./service";

const text = z.string().max(2000);
/** It came back through the browser, so check its shape before storing it. */
const discoverySchema: z.ZodType<Discovery | null> = z
  .object({
    at: z.iso.datetime(), reachable: z.boolean(), httpStatus: z.number().int().nullable(), url: text, finalHost: text.nullable(),
    title: text.nullable(), siteName: text.nullable().optional(), platform: z.enum(["wordpress", "other"]).nullable(), hasWoocommerce: z.boolean(),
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

export async function createSiteAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const discovery = discoverySchema.parse(formJson(fd, "discovery"));
    const user = await requireUser();
    const site = await createSite(user, readSite(fd), { discovery, stage: String(fd.get("stage") || "live") as Stage });
    after(() => enqueueSoon([site.id]));
    await redirectWith(`/sites/${site.id}`, "Site added. We are getting its data now.");
  });
}

export async function updateSiteAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    await updateSite(await requireUser(), siteId, readSite(fd));
    await redirectWith(`/sites/${siteId}`, "Site saved.");
  });
}

export async function renameSiteAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => { await renameSite(await requireUser(), siteId, String(fd.get("name") ?? "")); return "Name saved."; });
}
export async function setSitePeopleAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => { await setSitePeople(await requireUser(), siteId, (formJson(fd, "access") ?? []) as SiteInput["access"]); return "People saved."; });
}

export async function setSiteStatusAction(siteId: string, status: "active" | "paused") {
  return mutate(async () => setSiteStatus(await requireUser(), siteId, status === "active" ? "active" : "paused"));
}

export async function setSiteArchivedAction(siteId: string, archived: boolean) {
  return mutate(async () => setSiteArchived(await requireUser(), siteId, archived === true));
}

/** The page it goes to shows how far it is, and later the names of the backup. */
export async function deleteSiteAction(siteId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    const id = await requestDeletion(await requireUser(), siteId, { domain: String(fd.get("domain") ?? ""), password: String(fd.get("password") ?? "") });
    await redirectWith(`/sites/deleted/${id}`, "Started. The backup comes first.");
  });
}

export async function refreshSiteDataAction(siteId: string) {
  return mutate(async () => {
    await refreshSiteData(await requireUser(), siteId);
    return "Started. The site page shows how far it is.";
  });
}
export const retryPartAction = async (siteId: string, part: string) => mutate(async () => { await retryPart(await requireUser(), siteId, part); return "Trying again."; });
export const hideOnboardingAction = async (siteId: string) => mutate(async () => { await hideOnboarding(await requireUser(), siteId); return "Hidden."; });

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
    const ids = await importSites(await requireUser(), String(file));
    after(() => enqueueSoon(ids));
    return `Imported ${ids.length} site${ids.length === 1 ? "" : "s"}. We are getting their data now, and tell you when it is ready.`;
  });
}
