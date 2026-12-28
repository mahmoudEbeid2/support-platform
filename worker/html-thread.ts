import { parentPort } from "node:worker_threads";
import type { PageReply } from "@/core/html/page-thread";
import { ogSiteName, pageTitle } from "@/core/html/title";
import { PageUnreadable } from "@/core/html/unreadable";
import { wpObject, wpRoot } from "@/core/pages/findings";
import { iconUrls } from "@/core/sites/icon-urls";
import { pageMeta } from "@/modules/links/page-meta";
import { menuPages } from "@/modules/links/redesign-pages";
import { findWpError } from "@/modules/monitoring/checks/find-wp-error";
import { visibleText } from "@/modules/monitoring/checks/visible-text";
import { contactLinks } from "@/modules/monitoring/contact/contact-links";
import { extractContacts } from "@/modules/monitoring/contact/extract";
import { readContactPage } from "@/modules/monitoring/contact/read-page";
import { metaHides } from "@/modules/monitoring/hourly/meta-robots";
import { seenInPage } from "@/modules/monitoring/hourly/seen-in-page";

// Everything that looks into a page of someone else. `inPageThread` calls these by name.
// Nothing here may import the database: this thread only gets text and gives an answer.
const tasks: Record<string, (html: string, ...rest: never[]) => unknown> = {
  contactLinks, extractContacts, findWpError, iconUrls, menuPages, metaHides, ogSiteName, pageMeta, pageTitle, readContactPage, seenInPage, visibleText, wpObject, wpRoot,
};

const reply = (message: PageReply) => parentPort!.postMessage(message);

parentPort!.on("message", ({ task, args }: { task: string; args: [string, ...never[]] }) => {
  try {
    const run = tasks[task];
    if (!run) throw new Error(`No page task "${task}"`);
    reply({ value: run(...args) });
  } catch (err) {
    if (err instanceof PageUnreadable) reply({ error: err.why, unreadable: true });
    // The stack is full, or a text is too long: the page did that.
    else if (err instanceof RangeError) reply({ error: "it is too complicated", unreadable: true });
    else reply({ error: (err as Error).message, unreadable: false });
  }
});
reply({ ready: true });
