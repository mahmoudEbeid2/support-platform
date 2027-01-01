"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { headers } from "next/headers";
import { after } from "next/server";
import pLimit from "p-limit";
import { errorMessage, formFields, formJson, mutate, type FormState } from "@/core/actions";
import { confirmedNow } from "@/core/auth/confirm-cookie";
import { clientIp } from "@/core/auth/ip";
import { requireUser } from "@/core/auth/session";
import { enqueueSoon } from "@/core/sites/onboarding/service";
import { LimitError } from "@/core/auth/rate-limit";
import { ConfirmError, UserError } from "@/core/errors";
import { uuid } from "@/core/validation";
import { cancelCleanup, cleanupFolders, startCleanup, startPreview } from "./cleanup/service";
import type { PolicyInput, Scope } from "./cleanup/many";
import { deletePolicy, savePolicy, switchPolicy } from "./cleanup/policies";
import { cancelRun, chooseCopies, startRun, startRunPreview } from "./cleanup/runs";
import type { CleanupMode, CleanupRules } from "./cleanup/words";
import type { SiteRole } from "./constants";
import { itemRef, logItemCopy, openItem, setItemAccess, type ItemRef } from "./items";
import { importMailboxes, planImport, testRow, type Imported, type ImportRow, type Plan } from "./import/service";
import { loginResult, testMailbox, testTyped, type Tested } from "./login/service";
import { loginText, loginWorks, type LoginResult } from "./login/words";
import { addMailboxes, mailboxInput, saveMailbox, setMailboxArchived, type MailboxInput } from "./mailboxes";
import { checkSpam, requestSpamTest, testSeedInbox } from "./spam/service";
import { createShare, openShare, revokeShare, type Shared } from "./shares";
import { importTotp, openBackupCodes, openCode, removeTotp, saveTotp, saveTotpSettings, type TotpInput } from "./totp";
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
    const { password, notes, apiToken, ...fields } = formFields(fd);
    return saveAccount(
      await requireUser(), accountId && uuid.parse(accountId),
      { ...fields, isCritical: fd.get("isCritical") === "on", ...secrets(fd, password, notes), apiToken: fd.get("remove-apiToken") ? "" : apiToken || undefined } as unknown as AccountInput,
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

const typedMailbox = (fd: FormData) => {
  const { password, notes, ...fields } = formFields(fd);
  return { ...fields, ...secrets(fd, password, notes) } as unknown as MailboxInput;
};
const failure = (err: unknown) => ({ error: errorMessage(err), ...(err instanceof LimitError && { anyway: true as const }) });

/** `login`: how the test went. `anyway`: it can still be saved. */
export type LoginState = (NonNullable<FormState> & { login?: LoginResult; anyway?: true }) | null;

/** Logs in with what is typed in the form, and saves nothing. */
export async function testTypedMailboxAction(mailboxId: string | null, fd: FormData): Promise<{ error?: string; login?: LoginResult }> {
  try {
    const tested = await testTyped(await requireUser(), mailboxId && uuid.parse(mailboxId), mailboxInput.parse(typedMailbox(fd)));
    return tested ? { login: tested.result } : { error: "Type the password and at least one server first." };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

/** Tries the login first. When that fails, nothing is saved until they press "Save anyway", which sends the failed result along. */
export async function saveMailboxAction(siteId: string, mailboxId: string | null, _: FormState, fd: FormData): Promise<LoginState> {
  const id = mailboxId && uuid.parse(mailboxId);
  let tested: Tested | null = null;
  try {
    const [user, input] = [await requireUser(), typedMailbox(fd)];
    if (fd.has("anyway")) {
      const failed = loginResult.nullable().parse(formJson(fd, "anyway"));
      // That it works is only for us to say.
      tested = failed && !loginWorks(failed) ? { result: failed } : null;
    } else {
      tested = await testTyped(user, id, mailboxInput.parse(input), { onlyIfChanged: true });
      if (tested && !loginWorks(tested.result)) return { error: "The login doesn't work, so nothing is saved yet.", login: tested.result, anyway: true };
    }
  } catch (err) {
    return failure(err);
  }
  return mutate(async () => {
    const [user, input] = [await requireUser(), typedMailbox(fd)];
    if (id) await saveMailbox(user, id, input, tested);
    else await addMailboxes(user, uuid.parse(siteId), [input], [tested]);
    const how = tested && loginWorks(tested.result) ? " The login works." : "";
    return `${id ? "Mailbox saved." : "Mailbox added."}${how}`;
  });
}

/** More than this at once would look like an attack. The daily test does the rest. */
const TESTED_AT_ONCE = 10;

/** `failed`: what the test said, when they want to save anyway. */
export async function importMailboxesAction(siteId: string, list: MailboxInput[], failed?: (LoginResult | null)[]): Promise<(NonNullable<FormState> & { logins?: (LoginResult | null)[]; anyway?: true }) | null> {
  let logins: (Tested | null)[] = [];
  try {
    const user = await requireUser();
    const inputs = z.array(mailboxInput).min(1, "Nothing to save.").max(100).parse(list);
    if (failed) logins = z.array(loginResult.nullable()).max(100).parse(failed).map((result) => (result && !loginWorks(result) ? { result } : null));
    else if (inputs.length <= TESTED_AT_ONCE) {
      const limit = pLimit(3);
      logins = await Promise.all(inputs.map((input) => limit(() => testTyped(user, null, input))));
      const wrong = logins.filter((t) => t && !loginWorks(t.result)).length;
      if (wrong) return { error: `${wrong === 1 ? "One login doesn't" : `${wrong} logins don't`} work, so nothing is saved yet.`, logins: logins.map((t) => t?.result ?? null), anyway: true };
    }
  } catch (err) {
    return failure(err);
  }
  return mutate(async () => {
    const { length } = await addMailboxes(await requireUser(), uuid.parse(siteId), list, logins);
    return `${length === 1 ? "Mailbox added." : `${length} mailboxes added.`}${length > TESTED_AT_ONCE ? " The logins are tested tomorrow morning, or press Test login." : ""}`;
  });
}

/** What we know about these addresses. No password is sent for it. */
export async function planImportAction(addresses: string[]): Promise<{ plan?: Plan; error?: string }> {
  try {
    return { plan: await planImport(await requireUser(), addresses) };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

/** One line of an import. `wait`: too many this minute, so it is asked again. */
export async function testImportAction(input: MailboxInput): Promise<{ login?: LoginResult; proof?: string; wait?: true; error?: string }> {
  try {
    return (await testRow(await requireUser(), input)) ?? { error: "There is nothing to log in with." };
  } catch (err) {
    return err instanceof LimitError ? { wait: true } : { error: errorMessage(err) };
  }
}

export async function bulkImportAction(rows: ImportRow[]): Promise<{ done?: Imported; error?: string }> {
  try {
    const done = await importMailboxes(await requireUser(), rows);
    const added = done.sites.flatMap((s) => (s.isNew && s.id ? [s.id] : []));
    if (added.length) after(() => enqueueSoon(added));
    revalidatePath("/", "layout");
    return { done };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

/** Logs in with what is saved. */
export async function testMailboxAction(mailboxId: string) {
  return mutate(async () => {
    const { address, result } = await testMailbox(await requireUser(), uuid.parse(mailboxId));
    if (!loginWorks(result)) throw new UserError(`${address} · ${loginText(result)}`);
    return `${address} · ${loginText(result)}`;
  });
}

export async function setMailboxArchivedAction(mailboxId: string, archived: boolean) {
  return mutate(async () => {
    await setMailboxArchived(await requireUser(), uuid.parse(mailboxId), archived === true);
    return archived ? "Archived. Who opened it stays in the log." : "Restored.";
  });
}

/** The link and the PIN go to the screen of who made them, once. */
export async function createShareAction(ref: ItemRef, options: { hours: number; pin: boolean; to: string }): Promise<Revealed & { link?: Awaited<ReturnType<typeof createShare>> }> {
  try {
    const user = await requireUser();
    const link = await createShare(user, ref, options, await confirmedNow(user));
    revalidatePath("/", "layout");
    return { link };
  } catch (err) {
    return { error: errorMessage(err), ...(err instanceof ConfirmError && { confirm: true as const }) };
  }
}

export async function revokeShareAction(shareId: string) {
  return mutate(async () => {
    await revokeShare(await requireUser(), String(shareId));
    return "The link doesn't work any more.";
  });
}

/** Without signing in: the link is the key. */
export async function openShareAction(token: string, pin: string): Promise<{ error?: string; pin?: "missing" | "wrong"; shared?: Shared }> {
  try {
    return await openShare(z.string().max(200).parse(token), z.string().max(20).parse(pin), clientIp(await headers()));
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export type Code = { code: string; leftMs: number; period: number };
export async function codeAction(accountId: string): Promise<{ code?: Code; error?: string; confirm?: true }> {
  try {
    const user = await requireUser();
    const code = await openCode(user, uuid.parse(accountId), await confirmedNow(user));
    // The access log on the page.
    revalidatePath("/accounts/[id]", "page");
    return { code };
  } catch (err) {
    return { error: errorMessage(err), ...(err instanceof ConfirmError && { confirm: true as const }) };
  }
}

export async function backupCodesAction(accountId: string): Promise<Revealed> {
  try {
    const user = await requireUser();
    return { text: await openBackupCodes(user, uuid.parse(accountId), await confirmedNow(user)) };
  } catch (err) {
    return { error: errorMessage(err), ...(err instanceof ConfirmError && { confirm: true as const }) };
  }
}

export async function saveTotpAction(accountId: string, input: TotpInput, replace: boolean) {
  return mutate(async () => {
    await saveTotp(await requireUser(), uuid.parse(accountId), input, { replace: replace === true });
    return "2FA saved. Compare one code with your phone.";
  });
}

export async function importTotpAction(list: Parameters<typeof importTotp>[1]) {
  return mutate(async () => {
    const n = await importTotp(await requireUser(), list);
    return `2FA saved for ${n} account${n === 1 ? "" : "s"}.`;
  });
}

export async function saveTotpSettingsAction(accountId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    const typed = String(fd.get("backupCodes") ?? "");
    await saveTotpSettings(await requireUser(), uuid.parse(accountId), { notifyOwnerOnView: fd.get("notifyOwnerOnView") === "on", backupCodes: fd.get("remove-backupCodes") ? "" : typed || undefined });
    return "Saved.";
  });
}

export async function removeTotpAction(accountId: string) {
  return mutate(async () => {
    await removeTotp(await requireUser(), uuid.parse(accountId));
    return "2FA removed from here. It still works on the phone.";
  });
}

/* Cleaning up a mailbox. All but stopping ask for the person's own password, like opening a password does. */

const refused = (err: unknown) => ({ error: errorMessage(err), ...(err instanceof ConfirmError && { confirm: true as const }) });

export async function cleanupFoldersAction(mailboxId: string): Promise<NonNullable<FormState> & { found?: Awaited<ReturnType<typeof cleanupFolders>> }> {
  try {
    const user = await requireUser();
    return { found: await cleanupFolders(user, uuid.parse(mailboxId), await confirmedNow(user)) };
  } catch (err) {
    return refused(err);
  }
}

/** Answers with the id. Only looks. */
export async function previewCleanupAction(mailboxId: string, rules: CleanupRules): Promise<NonNullable<FormState> & { id?: string }> {
  try {
    const user = await requireUser();
    return { id: await startPreview(user, uuid.parse(mailboxId), rules, await confirmedNow(user)) };
  } catch (err) {
    return refused(err);
  }
}

export async function startCleanupAction(cleanupId: string, mode: CleanupMode, typed: string) {
  return mutate(async () => {
    const user = await requireUser();
    return `Cleaning up ${await startCleanup(user, uuid.parse(cleanupId), { mode, typed: String(typed) }, await confirmedNow(user))}. You can close this window.`;
  });
}

export async function cancelCleanupAction(cleanupId: string) {
  return mutate(async () => cancelCleanup(await requireUser(), uuid.parse(cleanupId)));
}

/** The download itself is a plain link, which can't ask for the password. */
export async function confirmedAction(): Promise<NonNullable<FormState>> {
  try {
    if (!(await confirmedNow(await requireUser())).confirmed) throw new ConfirmError();
    return { ok: "Confirmed." };
  } catch (err) {
    return refused(err);
  }
}

/* Many mailboxes at once. */

export async function previewRunAction(scope: Scope, rules: CleanupRules): Promise<NonNullable<FormState> & { id?: string }> {
  try {
    const user = await requireUser();
    return { id: await startRunPreview(user, scope, rules, await confirmedNow(user)) };
  } catch (err) {
    return refused(err);
  }
}

export async function startRunAction(runId: string, o: { mode: CleanupMode; typed: string; off: string[] }) {
  return mutate(async () => {
    const user = await requireUser();
    const n = await startRun(user, uuid.parse(runId), { mode: o.mode, typed: String(o.typed), off: o.off }, await confirmedNow(user));
    return `Cleaning up ${n} mailbox${n === 1 ? "" : "es"}. You can close this window.`;
  });
}

export async function cancelRunAction(runId: string) {
  return mutate(async () => cancelRun(await requireUser(), uuid.parse(runId)));
}

/** Then the browser opens the download. */
export async function chooseCopiesAction(runId: string, off: string[]): Promise<NonNullable<FormState>> {
  try {
    const user = await requireUser();
    await chooseCopies(user, uuid.parse(runId), off, await confirmedNow(user));
    return { ok: "Ready." };
  } catch (err) {
    return refused(err);
  }
}

export async function savePolicyAction(policyId: string | null, input: PolicyInput) {
  return mutate(async () => {
    const user = await requireUser();
    await savePolicy(user, policyId && uuid.parse(policyId), input, await confirmedNow(user));
    return "Policy saved.";
  });
}

export async function switchPolicyAction(policyId: string, on: boolean) {
  return mutate(async () => {
    const user = await requireUser();
    await switchPolicy(user, uuid.parse(policyId), on, await confirmedNow(user));
    return on ? "The policy is on." : "The policy is off.";
  });
}

export async function deletePolicyAction(policyId: string) {
  return mutate(async () => {
    await deletePolicy(await requireUser(), uuid.parse(policyId));
    return "Policy deleted.";
  });
}

/** SPF, DKIM, DMARC and the blocklists. */
export async function spamCheckAction(mailboxId: string) {
  return mutate(async () => {
    const { address, label } = await checkSpam(await requireUser(), uuid.parse(mailboxId));
    return `${address} · ${label.text}`;
  });
}

/** One real email from the mailbox to our own inbox. */
export async function spamTestAction(mailboxId: string) {
  return mutate(async () => `The test of ${await requestSpamTest(await requireUser(), uuid.parse(mailboxId))} started. The answer shows here, in two minutes at most.`);
}

export async function testSeedInboxAction() {
  return mutate(async () => testSeedInbox(await requireUser()));
}
