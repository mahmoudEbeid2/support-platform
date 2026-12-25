"use server";

import { errorMessage, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { importFigmaVersions } from "./figma";
import { approve, makeCurrent, previewLink, requestReview, setLinkAccess, setLinkStatus, setPinned, type LinkPreview } from "./service";

/** What was pasted into the dialog. */
export async function previewAction(url: string): Promise<{ value?: LinkPreview; error?: string }> {
  try {
    return { value: await previewLink(await requireUser(), url) };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

const run = (fn: (user: Awaited<ReturnType<typeof requireUser>>) => Promise<string>) => mutate(async () => fn(await requireUser()));

export const pinAction = async (id: string, on: boolean) => run(async (u) => { await setPinned(u, id, on); return on ? "Pinned." : "Not pinned any more."; });
export const statusAction = async (id: string, to: "current" | "archived") => run(async (u) => { await setLinkStatus(u, id, to); return to === "archived" ? "Archived." : "Restored."; });
export const reviewAction = async (versionId: string) => run(async (u) => { await requestReview(u, versionId); return "Asked for a review."; });
export const approveAction = async (versionId: string) => run(async (u) => { await approve(u, versionId); return "Approved. It is the current one now."; });
export const currentAction = async (versionId: string) => run(async (u) => { await makeCurrent(u, versionId); return "It is the current one now."; });
export const importAction = async (id: string) => run(async (u) => { const { added } = await importFigmaVersions(u, id); return added ? `${added} version${added === 1 ? "" : "s"} added.` : "Nothing new: only versions with a name in Figma are brought in."; });
export const accessAction = async (id: string, _: FormState, fd: FormData) =>
  run(async (u) => { await setLinkAccess(u, id, { private: fd.has("private"), userIds: fd.getAll("person").map(String), teamIds: fd.getAll("team").map(String) }); return "Saved."; });
