"use server";

import { after } from "next/server";
import { errorMessage, formFields, mutate, type FormState } from "@/core/actions";
import { requireUser } from "@/core/auth/session";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { inPageThread } from "@/core/html/page-thread";
import { readOr } from "@/core/html/unreadable";
import { safeFetch } from "@/core/http/safe-fetch";
import { getSite } from "@/core/sites/service";
import { uuid } from "@/core/validation";
import { can, type CurrentUser } from "@/core/permissions/can";
import { checkOne } from "@/modules/links/health";
import { linkPath } from "@/modules/links/constants";
import { attachDesign } from "@/modules/links/redesign";
import { suggestPages, type menuPages, type PageIdea } from "@/modules/links/redesign-pages";
import { addLink, addVersion, updateLink, type About } from "@/modules/links/service";
import { sitemapPages } from "@/modules/monitoring/content";
import { probeAddresses } from "@/modules/monitoring/uptime";
import { findTicket } from "@/modules/tickets/access";
import { linkToTicket } from "@/modules/tickets/service";
import { accountNames, linkContext, type LinkContext } from "./context";

/** The ticket it was made for, which then shows the version, and the page of a redesign it is the design of. */
async function aboutOf(user: CurrentUser, fd: FormData): Promise<About> {
  const number = Number(fd.get("ticket"));
  const page = String(fd.get("page") ?? "");
  const ticket = number ? await findTicket(db, user, number) : null;
  return {
    ticket: ticket && { id: ticket.id, number: ticket.number },
    also: async (tx, link, v) => {
      if (page) await attachDesign(tx, user, page, link);
      if (ticket) await linkToTicket(tx, user, ticket.id, { kind: "link", refId: v.id, title: link.private ? "A private link" : `${link.name} v${v.number}`, href: linkPath(link.siteId, link.id) });
    },
  };
}

/** Only an account they can see. Undefined: the form didn't have it. */
async function accountOf(user: CurrentUser, fd: FormData) {
  if (!fd.has("sourceAccountId")) return undefined;
  const id = String(fd.get("sourceAccountId"));
  if (id && !(await accountNames(user))?.some((a) => a.id === id)) throw new UserError("Account not found.");
  return id || null;
}
type Input<F extends (u: CurrentUser, ...rest: never[]) => unknown> = Parameters<F> extends [unknown, ...infer R] ? R : never;

const checkSoon = (user: CurrentUser, id: string) => after(() => checkOne(user.workspace.id, id, probeAddresses).catch((err: Error) => console.error("[links] first check:", err.message)));

/** Answers with the id of the new link. */
export async function addLinkAction(_: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    const input = { ...formFields(fd), isPinned: fd.has("isPinned"), private: fd.has("private"), logWork: fd.has("logWork"), sourceAccountId: await accountOf(user, fd) };
    const { link } = await addLink(user, input as unknown as Input<typeof addLink>[0], await aboutOf(user, fd));
    checkSoon(user, link.id);
    return link.id;
  });
}

export async function addVersionAction(linkId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    const input = { ...formFields(fd), makeCurrent: fd.has("makeCurrent"), review: fd.has("review"), logWork: fd.has("logWork") };
    const { version } = await addVersion(user, linkId, input as unknown as Input<typeof addVersion>[1], await aboutOf(user, fd));
    if (version.isCurrent || input.makeCurrent) checkSoon(user, linkId);
    return `v${version.number} is saved.`;
  });
}

export async function editLinkAction(linkId: string, _: FormState, fd: FormData) {
  return mutate(async () => {
    const user = await requireUser();
    await updateLink(user, linkId, { ...formFields(fd), sourceAccountId: await accountOf(user, fd) } as unknown as Input<typeof updateLink>[1]);
    return "Saved.";
  });
}

const readMenu = inPageThread<typeof menuPages>("menuPages");
/** For a new redesign: what is in the menu and in the sitemap of the site now. */
export async function suggestPagesAction(siteId: string): Promise<{ value?: PageIdea[]; error?: string }> {
  try {
    const user = await requireUser();
    const site = await getSite(user, uuid.parse(siteId));
    if (!can(user, "links.manage", { siteId })) throw new UserError("You can't start a redesign.");
    const [home, urls] = await Promise.all([safeFetch(site.url, { timeoutMs: 10_000 }).catch(() => null), sitemapPages(user, siteId)]);
    return { value: suggestPages(site.url, home && home.status < 400 ? await readOr(readMenu(home.body, home.url), []) : [], urls) };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

/** For a dialog that opens somewhere else, such as in the chat. */
export async function linkContextAction(): Promise<{ value?: LinkContext; error?: string }> {
  try {
    const context = await linkContext(await requireUser());
    if (!context) throw new UserError("You can't add links.");
    return { value: context };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}
