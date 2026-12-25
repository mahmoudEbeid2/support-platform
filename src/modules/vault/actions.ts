"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errorMessage, formFields, formJson, mutate, type FormState } from "@/core/actions";
import { confirmedNow } from "@/core/auth/confirm-cookie";
import { requireUser } from "@/core/auth/session";
import { ConfirmError } from "@/core/errors";
import { uuid } from "@/core/validation";
import type { SiteRole } from "./constants";
import { itemRef, logItemCopy, openItem, setItemAccess, type ItemRef } from "./items";
import { addMailboxes, saveMailbox, setMailboxArchived, type MailboxInput } from "./mailboxes";
import { confirmLinks, linkSite, linkSites, pair, saveAccount, setAccountArchived, unlinkSite, unlinkSiteRole, type AccountInput, type Pair } from "./service";

export type Revealed = { text?: string; error?: string; confirm?: true };

/** Only this one answers with a secret. It goes to the screen of the person who asked, and nowhere else. */
export async function revealAction(ref: ItemRef, field: "secret" | "notes"): Promise<Revealed> {
  try {
    const user = await requireUser();
    const text = await openItem(user, itemRef.parse(ref), field === "notes" ? "notes" : "secret", await confirmedNow(user));
    // The access log on the page.
    revalidatePath("/accounts/[id]", "page");
    return { text };
  } catch (err) {
    return { error: errorMessage(err), ...(err instanceof ConfirmError && { confirm: true as const }) };
  }
}

export async function logCopyAction(ref: ItemRef) {
  return mutate(async () => logItemCopy(await requireUser(), itemRef.parse(ref)));
}

const pairs = z.array(pair).max(2000);

/** Nothing typed: it stays. */
const secrets = (fd: FormData, password?: string, notes?: string) => {
  const secret = (name: string, typed: string | undefined) => (fd.get(`remove-${name}`) ? "" : typed || undefined);
  return { password: secret("password", password), notes: secret("notes", notes) };
};

/** Answers with the id. Fields that are missing stay as they are, so the saved password never has to come to the browser. */
export async function saveAccountAction(accountId: string | null, _: FormState, fd: FormData) {
  return mutate(async () => {
    const { password, notes, ...fields } = formFields(fd);
    return saveAccount(
      await requireUser(), accountId && uuid.parse(accountId),
      { ...fields, isCritical: fd.get("isCritical") === "on", ...secrets(fd, password, notes) } as unknown as AccountInput,
      { link: pairs.parse(formJson(fd, "link") ?? []), refuse: pairs.parse(formJson(fd, "refuse") ?? []) },
    );
  });
}

export async function setAccessAction(ref: ItemRef, _: FormState, fd: FormData) {
  return mutate(async () => setItemAccess(await requireUser(), itemRef.parse(ref), { userIds: fd.getAll("person").map(String), teamIds: fd.getAll("team").map(String) }));
}

export async function setAccountArchivedAction(accountId: string, archived: boolean) {
  return mutate(async () => {
    await setAccountArchived(await requireUser(), uuid.parse(accountId), archived === true);
    return archived ? "Archived. Who opened it stays in the log." : "Restored.";
  });
}

export async function linkSitesAction(accountId: string, list: Pair[]) {
  return mutate(async () => {
    const n = await linkSites(await requireUser(), uuid.parse(accountId), list);
    return `${n} site${n === 1 ? "" : "s"} linked.`;
  });
}

export async function confirmLinksAction(linkIds: string[]) {
  return mutate(async () => {
    await confirmLinks(await requireUser(), linkIds);
    return "Confirmed.";
  });
}

export async function unlinkAction(linkId: string) {
  return mutate(async () => {
    await unlinkSite(await requireUser(), linkId);
    return "Unlinked.";
  });
}

/** Which account a site uses for something. Without one, it is unlinked. */
export async function chooseAccountAction(siteId: string, role: SiteRole, _: FormState, fd: FormData) {
  return mutate(async () => {
    const [user, accountId] = [await requireUser(), String(fd.get("accountId") ?? "")];
    if (accountId) await linkSite(user, accountId, uuid.parse(siteId), role);
    else await unlinkSiteRole(user, uuid.parse(siteId), role);
    return accountId ? "Linked." : "Unlinked.";
  });
}

/** From the page of an account: any site, for anything. */
export async function linkOneAction(accountId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    await linkSite(await requireUser(), uuid.parse(accountId), z.uuid("Choose a site").parse(fd.get("siteId")), String(fd.get("role")) as SiteRole);
    return "Linked.";
  });
}

export async function saveMailboxAction(siteId: string, mailboxId: string | null, _: FormState, fd: FormData) {
  return mutate(async () => {
    const [user, { password, notes, ...fields }] = [await requireUser(), formFields(fd)];
    const input = { ...fields, ...secrets(fd, password, notes) } as unknown as MailboxInput;
    if (mailboxId) await saveMailbox(user, uuid.parse(mailboxId), input);
    else await addMailboxes(user, uuid.parse(siteId), [input]);
    return mailboxId ? "Mailbox saved." : "Mailbox added.";
  });
}

export async function importMailboxesAction(siteId: string, list: MailboxInput[]) {
  return mutate(async () => {
    const { length } = await addMailboxes(await requireUser(), uuid.parse(siteId), list);
    return length === 1 ? "Mailbox added." : `${length} mailboxes added.`;
  });
}

export async function setMailboxArchivedAction(mailboxId: string, archived: boolean) {
  return mutate(async () => {
    await setMailboxArchived(await requireUser(), uuid.parse(mailboxId), archived === true);
    return archived ? "Archived. Who opened it stays in the log." : "Restored.";
  });
}
