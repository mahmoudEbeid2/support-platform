"use server";

import { formFields, formJson, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { addPages, endRedesign, removePage, setPageStatus, startRedesign, updatePage, updateRedesign, type pageInput, type redesignInput, type startInput } from "./redesign";
import { PAGE_STATUS_LABELS, type PageStatus } from "./redesign-status";
import type { z } from "zod";

const run = (fn: (user: Awaited<ReturnType<typeof requireUser>>) => Promise<string>) => mutate(async () => fn(await requireUser()));

export const startRedesignAction = async (siteId: string, _: FormState, fd: FormData) =>
  run(async (u) => { await startRedesign(u, siteId, { ...formFields(fd), pages: formJson(fd, "pages") ?? [] } as z.input<typeof startInput>); return "The redesign has started."; });
export const updateRedesignAction = async (id: string, _: FormState, fd: FormData) => run(async (u) => { await updateRedesign(u, id, formFields(fd) as z.input<typeof redesignInput>); return "Saved."; });
export const endRedesignAction = async (id: string, to: "finished" | "stopped") => run(async (u) => { await endRedesign(u, id, to === "finished" ? "finished" : "stopped"); return to === "finished" ? "The redesign is finished." : "The redesign is stopped."; });
export const addPageAction = async (id: string, _: FormState, fd: FormData) => run(async (u) => { await addPages(u, id, [{ name: String(fd.get("name") ?? ""), currentUrl: String(fd.get("currentUrl") ?? "") }]); return "Page added."; });
export const updatePageAction = async (pageId: string, _: FormState, fd: FormData) => run(async (u) => { await updatePage(u, pageId, formFields(fd) as z.input<typeof pageInput>); return "Saved."; });
export const removePageAction = async (pageId: string) => run(async (u) => { await removePage(u, pageId); return "Removed from the redesign."; });
export const pageStatusAction = async (pageId: string, to: PageStatus) => run(async (u) => { await setPageStatus(u, pageId, to); return `${PAGE_STATUS_LABELS[to]}.`; });
