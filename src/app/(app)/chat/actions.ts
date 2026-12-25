"use server";

import { errorMessage, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { can } from "@/core/permissions/can";
import { vaultProblem } from "@/core/secrets/crypto";
import { getSite } from "@/core/sites/service";
import { uuid } from "@/core/validation";
import { messagePath } from "@/modules/chat/constants";
import { addNote, getMessage } from "@/modules/chat/service";
import { copyToTicket } from "@/modules/tickets/files";
import { newTicketOf } from "@/modules/tickets/form";
import { createTicket, newTicketOptions } from "@/modules/tickets/service";
import type { FormContext } from "@/modules/vault/ui/account-dialog";
import type { MailSite } from "@/modules/vault/ui/mailbox-dialog";
import { formContext } from "../accounts/context";
import { accountsOf } from "../sites/[id]/accounts-of";

/** What the new-ticket dialog needs, with copies of the files of the message. */
export async function prepareTicketAction(messageId: string) {
  try {
    const user = await requireUser();
    const [m, options] = [await getMessage(user, messageId), await newTicketOptions(user)];
    if (!options) throw new UserError("You can't open tickets.");
    const files = [];
    for (const f of m.files) files.push(await copyToTicket(user, f));
    return { value: { options, files } };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

/** The ticket links back to the message, and the channel says that there is one. */
export async function turnIntoTicketAction(messageId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    const m = await getMessage(user, messageId);
    const ticket = await createTicket(user, newTicketOf(fd), {
      links: [{ kind: "chat", refId: m.id, title: `Chat message in ${m.channel.name}`, href: messagePath(m.siteId, m.seq) }],
      also: (tx, t) => addNote(tx, user, m.siteId, `opened ticket #${t.number} from a message`, m.id),
    });
    return String(ticket.number);
  });
}

/** For the dialog that saves a password instead of sending it. */
export async function saveContextAction(siteId: string | null): Promise<{ value?: { account: FormContext | null; mail: MailSite | null; problem: string | null }; error?: string }> {
  try {
    const user = await requireUser();
    let mail: MailSite | null = null;
    if (siteId && can(user, "vault.manage", { siteId: uuid.parse(siteId) })) {
      const [site, accounts] = await Promise.all([getSite(user, siteId), accountsOf(user, siteId)]);
      mail = { id: site.id, domain: site.registrableDomain, provider: accounts?.found.email_hosting?.[0] ?? "" };
    }
    return { value: { account: await formContext(user), mail, problem: vaultProblem() } };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}
