import type { ModuleManifest } from "@/core/modules/types";
import { MB, messagesText, sizeText } from "./cleanup/words";
import { everyText, mailboxesText, type Every } from "./cleanup/many";
import { FULL, REVEALS_PER_HOUR } from "./constants";

export const vaultManifest: ModuleManifest = {
  key: "vault",
  name: "Accounts",
  permissions: [
    { key: "vault.read", label: "View accounts: names, providers and their sites", siteScoped: true },
    { key: "vault.reveal", label: "See passwords, of the accounts they were given", siteScoped: true, needsTwoFactor: true },
    { key: "vault.totp", label: "See 2FA codes, of the accounts they were given", siteScoped: true, needsTwoFactor: true, perPerson: true },
    { key: "vault.share", label: "Share a password with a link that works once", siteScoped: true },
    { key: "vault.cleanup", label: "Clean up mailboxes: delete old emails, of the mailboxes they were given", siteScoped: true },
    { key: "vault.manage", label: "Add and change accounts, and who can see them", siteScoped: false },
  ],
  defaultGrants: {
    admin: ["vault.read", "vault.reveal", "vault.totp", "vault.share", "vault.cleanup", "vault.manage"],
    developer: ["vault.read", "vault.reveal"],
    designer: ["vault.read"],
  },
  nav: [
    { label: "Accounts", href: "/accounts", icon: "key", permission: "vault.read", order: 25, keywords: "vault passwords logins hosting registrar" },
    { label: "Add account", href: "/accounts?add=1", icon: "plus", permission: "vault.manage", order: 65, searchOnly: true, keywords: "new password login" },
    { label: "Who opened passwords", href: "/accounts/log", icon: "list", permission: "vault.manage", order: 66, searchOnly: true, keywords: "access log report vault" },
    { label: "Cleanup policies", href: "/admin/settings/email/cleanup", icon: "settings", permission: "vault.cleanup", order: 56, searchOnly: true, everywhere: true, keywords: "mailbox spam trash empty space schedule" },
  ],
  siteTabs: [{ key: "accounts", label: "Accounts", permission: "vault.read", order: 25 }],
  kinds: { "vault.limit": { category: "vault", label: "Someone opened unusually many passwords" }, "vault.totp_viewed": { category: "vault", label: "2FA code viewed" }, "vault.mailbox_full": { category: "email", label: "A mailbox is almost full" }, "vault.mailbox_cleaned": { category: "email", label: "A mailbox was cleaned up" }, "vault.policy_run": { category: "email", label: "A cleanup policy ran" }, "vault.mailbox_login": { category: "email", label: "Mailbox password changed or wrong" }, "vault.mail_listed": { category: "email", label: "Emails are on a blocklist" } },
  events: {
    "vault.mailbox_full": {
      severity: (p) => (Number(p.percent) >= FULL.critical ? "critical" : "warning"),
      readPermission: "vault.read", ackPermission: "vault.read", closeOnAck: true, kind: "vault.mailbox_full", path: (e) => `/sites/${e.siteId}/accounts#${e.payload.mailboxId}`,
      render: (e, { link }) => ({
        title: `${Number(e.payload.percent) >= FULL.critical ? "🔴" : "🟡"} ${e.payload.address} is ${e.payload.percent}% full`,
        lines: [`${Math.round(Number(e.payload.used)).toLocaleString("en")} of ${Math.round(Number(e.payload.limit)).toLocaleString("en")} MB used.`, "When it is full, new emails are sent back. Empty it, or give it more space."],
        actions: [
          { label: "Free up space", href: link(`/sites/${e.site?.id}/accounts?cleanup=${e.payload.mailboxId}#${e.payload.mailboxId}`) },
          { label: "Open the mailbox", href: link(`/sites/${e.site?.id}/accounts#${e.payload.mailboxId}`) },
        ],
      }),
    },
    "vault.mailbox_cleaned": {
      severity: (p) => (p.state === "failed" || Number(p.problems) ? "warning" : "info"),
      readPermission: "vault.read", kind: "vault.mailbox_cleaned", path: (e) => `/sites/${e.siteId}/accounts#${e.payload.mailboxId}`,
      render: (e, { link }) => {
        const p = e.payload;
        const gb = (mb: unknown) => sizeText(Number(mb) * MB);
        return {
          title: `${p.state === "failed" || Number(p.problems) ? "🟡" : "🧹"} ${p.who} cleaned up ${p.address}`,
          lines: [
            `${p.detail}.`, ...(p.error ? [String(p.error)] : []),
            `Space freed: ${gb(p.freedMb)}.${p.usedMb === null ? "" : ` Used now: ${gb(p.usedMb)}${p.limitMb ? ` of ${gb(p.limitMb)}` : ""}.`}`,
          ],
          actions: [{ label: "Open the mailbox", href: link(`/sites/${e.site?.id}/accounts#${p.mailboxId}`) }],
        };
      },
    },
    // The same kind of news as for one mailbox, but once for the site.
    "vault.site_cleaned": {
      severity: (p) => ((p.problems as string[]).length ? "warning" : "info"),
      readPermission: "vault.read", kind: "vault.mailbox_cleaned", path: (e) => `/sites/${e.siteId}/accounts`,
      render: (e, { link }) => {
        const p = e.payload;
        const problems = p.problems as string[];
        return {
          title: `${problems.length ? "🟡" : "🧹"} ${p.who} cleaned up ${mailboxesText(Number(p.mailboxes))} of ${e.site?.name ?? "a site"}`,
          lines: [`${messagesText(Number(p.messages))}, ${sizeText(Number(p.bytes))} (${p.what})${Number(p.messages) ? `, ${p.how}` : ""}${p.cancelled ? ", stopped by hand" : ""}.`, `Space freed: ${sizeText(Number(p.freed))}.`, ...(p.list as string[]), ...problems.map((x) => `Didn't work: ${x}`)],
          actions: [{ label: "Open the mailboxes", href: link(`/sites/${e.site?.id}/accounts`) }],
        };
      },
    },
    "vault.policy_run": {
      severity: (p) => (p.error || Number(p.failed) ? "warning" : "info"),
      readPermission: "vault.cleanup", kind: "vault.policy_run", path: () => "/admin/settings/email/cleanup", history: false,
      render: (e, { link }) => {
        const p = e.payload;
        const problems = p.problems as string[];
        const title = `${everyText(p.every as Every)} cleanup${p.dry ? " (dry run)" : ""}`;
        return {
          title: `${p.error || problems.length ? "🟡" : "🧹"} ${title}: ${p.error ? "it didn't run" : p.text}`,
          lines: [
            `Policy: ${p.policy}.`, ...(p.error ? [String(p.error)] : []), ...(p.cancelled ? ["It was stopped by hand."] : []),
            ...(p.dry && !p.error ? ["Nothing was changed: this run only looked."] : []),
            ...(!p.dry && Number(p.movedMb) ? [`${sizeText(Number(p.movedMb) * MB)} was moved to Trash and still takes space until the trash is emptied.`] : []),
            ...(Number(p.more) ? [`${mailboxesText(Number(p.more))} had more than one run may take. The next run goes on.`] : []),
            ...problems.map((x) => `Didn't work: ${x}`), ...(Number(p.failed) > problems.length ? [`And ${Number(p.failed) - problems.length} more.`] : []),
            ...(Number(p.skipped) ? [`Skipped: ${mailboxesText(Number(p.skipped))}.`] : []),
          ],
          actions: [{ label: "See the run", href: link("/admin/settings/email/cleanup") }],
        };
      },
    },
    "vault.mailbox_login": {
      severity: "warning", readPermission: "vault.read", ackPermission: "vault.read", kind: "vault.mailbox_login", path: (e) => `/sites/${e.siteId}/accounts#${e.payload.mailboxId}`,
      render: (e, { link }) => ({
        title: `🟡 The password of ${e.payload.address} was changed or is wrong`,
        lines: ["The login worked before, and now the server refuses it.", "Ask who changed it, save the new password here, and press Test login."],
        actions: [{ label: "Open the mailbox", href: link(`/sites/${e.site?.id}/accounts#${e.payload.mailboxId}`) }],
      }),
    },
    "vault.mail_listed": {
      severity: (p) => (p.spamhaus ? "critical" : "warning"),
      readPermission: "vault.read", ackPermission: "vault.read", kind: "vault.mail_listed", path: (e) => `/sites/${e.payload.siteId}/accounts#${e.payload.mailboxId}`,
      render: (e, { link }) => {
        const [lists, sites] = [(e.payload.lists as string[]).join(", "), Number(e.payload.sites)];
        return {
          title: `${e.payload.spamhaus ? "🔴" : "🟡"} ${e.payload.target} is on a blocklist: ${lists}`,
          lines: [`Emails ${e.payload.kind === "ip" ? "from this server" : "of this domain"} can go to spam or be refused.`, ...(sites > 1 ? [`${sites} sites send with it.`] : []), "Find out who sends the spam first, then ask the list to remove it."],
          actions: [{ label: "See what to do", href: link(`/sites/${e.payload.siteId}/accounts#${e.payload.mailboxId}`) }],
        };
      },
    },
    "vault.totp_viewed": {
      severity: "warning", readPermission: "vault.manage", kind: "vault.totp_viewed", path: (e) => `/accounts/${e.payload.accountId}`, history: false,
      render: (e, { link, date }) => ({
        title: `🔑 2FA code viewed: ${e.payload.account}`,
        lines: [`${e.payload.who} looked at ${e.payload.backup ? "the backup codes" : "the code"}.`, `At: ${date(e.createdAt)}`],
        actions: [{ label: "Open the account", href: link(`/accounts/${e.payload.accountId}`) }],
      }),
    },
    "vault.limit": {
      severity: "critical", readPermission: "vault.manage", kind: "vault.limit", path: () => "/accounts/log", history: false,
      render: (e, { link, date }) => ({
        title: `🔴 ${e.payload.who} opened ${REVEALS_PER_HOUR} passwords or codes in one hour`,
        lines: ["They can't open more until the hour is over.", `At: ${date(e.createdAt)}`, "If you didn't expect this, disable the user and change those passwords."],
        actions: [{ label: "Open the users", href: link("/admin/users") }],
      }),
    },
  },
  jobs: [{ key: "vault.quotas", label: "Mailbox usage", cron: "40 5 * * *", staleAfterMinutes: 36 * 60, timeoutSeconds: 600, retries: 1 },
    // No retry: a wrong password that is tried again and again gets our server blocked.
    { key: "vault.logins", label: "Mailbox logins", cron: "20 6 * * *", staleAfterMinutes: 36 * 60, timeoutSeconds: 3600, retries: 0 },
    { key: "vault.spam", label: "Blocklists and email DNS", cron: "50 6 * * *", staleAfterMinutes: 36 * 60, timeoutSeconds: 1800, retries: 1 }],
};
