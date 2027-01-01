/** What an action did, to put after the person's name: "changed the site". */
export const ACTIONS: Record<string, string> = {
  "account.push_on": "turned on push notifications for a device",
  "account.push_off": "removed a device from push notifications",
  "account.push_rename": "renamed one of their devices",
  "account.telegram_connect": "connected their Telegram",
  "account.telegram_disconnect": "disconnected their Telegram",
  "account.mute": "switched off some of their own notifications",
  "account.unmute": "switched on some of their own notifications",
  "notifications.rule_create": "added a notification rule for",
  "notifications.rule_update": "changed who hears about",
  "notifications.rule_reset": "went back to the default for",
  "notifications.rule_delete": "deleted the notification rule for",
  "notifications.override_save": "changed who hears about the site",
  "notifications.override_delete": "removed the site's own notification rule of",
  "auth.login": "signed in",
  "auth.login_failed": "couldn't sign in",
  "auth.logout": "signed out",
  "account.2fa_on": "turned on 2FA for their account",
  "account.2fa_off": "turned off 2FA for their account",
  "account.2fa_replace": "set up 2FA again for their account",
  "account.2fa_codes": "made new backup codes for their account",
  "user.2fa_reset": "reset the 2FA of",
  "user.permissions": "changed the extra permissions of",
  "auth.password_reset": "chose a new password",
  "client.create": "added the client",
  "client.update": "changed the client",
  "client.archive": "archived the client",
  "event.ack": "is on it:",
  "job.run": "started the job",
  "job.pause": "paused the job",
  "job.resume": "resumed the job",
  "module.enable": "turned on",
  "module.disable": "turned off",
  "module.settings_change": "changed the settings of",
  "monitoring.accept_change": "accepted a change on",
  "monitoring.accept_page_size": "accepted the new page size of",
  "monitoring.false_alarm": "marked a false alarm on",
  "monitoring.false_alarm_undo": "took back a false alarm on",
  "monitoring.manual_expiry": "set the domain's expiry date of",
  "monitoring.manual_provider": "set a provider of",
  "monitoring.where_we_pay": "changed where we pay for the domain of",
  "monitoring.reach": "looked if it is really down:",
  "monitoring.dns_fine": "said that the other DNS answers are fine on",
  "monitoring.countries": "changed the check from other countries of",
  "monitoring.contact_info": "changed the contact info of",
  "monitoring.contact_ignore": "ignored a contact value on",
  "monitoring.contact_unignore": "stopped ignoring a contact value on",
  "monitoring.settings_change": "changed the checks of",
  "renewal.create": "added the renewal",
  "renewal.update": "changed the renewal",
  "renewal.renew": "renewed",
  "renewal.archive": "removed the renewal",
  "role.create": "added the role",
  "role.update": "changed the role",
  "role.delete": "deleted the role",
  "settings.email": "changed the settings of",
  "settings.push": "changed the keys for",
  "settings.two_factor": "changed who needs two-factor sign-in",
  "settings.update": "changed the workspace settings",
  "site.create": "added the site",
  "site.update": "changed the site",
  "site.import": "imported sites",
  "site.discover": "looked up the site again",
  "site.refresh": "asked for fresh data of the site",
  "site.refresh_hide": "hid what failed while getting the site data",
  "site.stage": "changed the stage of the site",
  "site.go_live": "went live with the site",
  "site.pause": "paused the site",
  "site.resume": "resumed the site",
  "site.archive": "archived the site",
  "site.restore": "restored the site",
  "site.delete": "deleted",
  "ticket.attach": "tied to a problem the ticket",
  "ticket.create": "opened the ticket",
  "ticket.assign": "assigned the ticket",
  "ticket.update": "changed the ticket",
  "ticket.done": "finished the ticket",
  "ticket.reopen": "reopened the ticket",
  "ticket.follow": "follows the ticket",
  "ticket.unfollow": "stopped following the ticket",
  "ticket.comment_delete": "deleted a reply on the ticket",
  "vault.create": "added the account",
  "vault.update": "changed the account",
  "vault.access": "changed who can see the password of",
  "vault.link": "linked a site to the account",
  "vault.confirm": "confirmed the sites of the account",
  "vault.auto_link": "linked a site by itself to the account",
  "vault.unlink": "unlinked a site from the account",
  "vault.archive": "archived the account",
  "vault.restore": "restored the account",
  "chat.edit": "changed a message in the chat of",
  "chat.delete": "deleted a message in the chat of",
  "link.create": "added the link",
  "link.update": "changed the link",
  "link.version": "added a new version of",
  "link.current": "made another version the current one of",
  "link.review": "asked for a review of",
  "link.approve": "approved",
  "link.archive": "archived the link",
  "link.restore": "restored the link",
  "link.pin": "pinned the link",
  "link.unpin": "unpinned the link",
  "redesign.start": "started the redesign",
  "redesign.update": "changed the redesign",
  "redesign.finish": "finished the redesign",
  "redesign.stop": "stopped the redesign",
  "redesign.pages": "changed the pages of the redesign",
  "redesign.page": "changed the redesign page",
  "redesign.status": "moved the redesign page",
  "link.import": "brought in versions from Figma for",
  "link.access": "changed who can see the link",
  "vault.totp": "changed the 2FA of",
  "vault.share": "made a share link for",
  "vault.share_revoke": "took back a share link of",
  "mailbox.create": "added the mailbox",
  "mailbox.import": "imported",
  "mailbox.update": "changed the mailbox",
  "mailbox.access": "changed who can see the password of",
  "mailbox.test": "tested the login of",
  "mailbox.spam_check": "ran a spam check of",
  "mailbox.spam_test": "sent a spam test from",
  "mailbox.cleanup_start": "started to clean up",
  "mailbox.cleanup": "cleaned up",
  "mailbox.export": "downloaded a copy of emails from",
  "mailbox.run_start": "started to clean up",
  "mailbox.run": "cleaned up",
  "mailbox.run_dry": "only looked, without a change, at",
  "mailbox.run_export": "downloaded copies of emails from",
  "cleanup_policy.create": "added the cleanup policy",
  "cleanup_policy.update": "changed the cleanup policy",
  "cleanup_policy.on": "switched on the cleanup policy",
  "cleanup_policy.off": "switched off the cleanup policy",
  "cleanup_policy.delete": "deleted the cleanup policy",
  "mailbox.archive": "archived the mailbox",
  "mailbox.restore": "restored the mailbox",
  "worklog.create": "logged work:",
  "worklog.update": "changed the logged work",
  "worklog.delete": "deleted the logged work",
  "worklog.reminders": "changed the work log reminders of",
  "team.create": "added the team",
  "team.update": "changed the team",
  "team.delete": "deleted the team",
  "user.seed": "created the first owner",
  "user.invite": "invited",
  "user.invite_accept": "joined",
  "user.invite_resend": "sent the invitation again to",
  "user.invite_revoke": "withdrew the invitation of",
  "user.password_reset_sent": "sent a password reset to",
  "user.role_change": "changed the role of",
  "user.sites_change": "changed the assigned sites of",
  "user.enable": "enabled",
  "user.disable": "disabled",
};

/** The person did it to themselves or to everything, so a target would only repeat it. */
const NO_TARGET = /^(auth\.|account\.|settings\.|site\.import$|user\.(seed|invite_accept)$)/;

/** What comes after the target. */
const AFTER: Record<string, string> = { "site.delete": "permanently" };

export const describeAction = (action: string) => ({ text: ACTIONS[action] ?? action, showsTarget: !NO_TARGET.test(action), ...(AFTER[action] && { after: AFTER[action] }) });

/** For the filter. The value is what the action starts with. */
export const AREAS = [
  { value: "site.", label: "Sites" }, { value: "monitoring.", label: "Checks" }, { value: "event.", label: "Problems" }, { value: "renewal.", label: "Renewals" },
  { value: "ticket.", label: "Tickets" }, { value: "worklog.", label: "Work log" }, { value: "client.", label: "Clients" }, { value: "user.", label: "Users" }, { value: "team.", label: "Teams" }, { value: "role.", label: "Roles" }, { value: "job.", label: "Jobs" },
  { value: "module.", label: "Modules" }, { value: "settings.", label: "Settings" }, { value: "notifications.", label: "Notification rules" }, { value: "auth.", label: "Signing in" },
];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isChange = (v: unknown): v is { from: unknown; to: unknown } => isObject(v) && "from" in v && "to" in v;
/** "sitemapUrl" is "Sitemap url". */
const label = (key: string) => key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^(.)(.*)$/, (_, a: string, b: string) => a.toUpperCase() + b.toLowerCase()).replace(/ id$/, "").replace(/^Smtp\b/, "SMTP");

function show(v: unknown, names: Record<string, string>): string {
  if (v === null || v === undefined || v === "") return "nothing";
  if (typeof v === "boolean") return v ? "on" : "off";
  if (Array.isArray(v)) return v.length ? v.map((x) => show(x, names)).join(", ") : "nothing";
  if (isObject(v)) return Object.entries(v).map(([k, x]) => `${label(k)}: ${show(x, names)}`).join(", ") || "nothing";
  return names[String(v)] ?? String(v);
}

export type Detail = { label: string; from?: string; to: string };

/** The saved details as lines: "Name: before → after". `names` says what the IDs in them are. */
export function describeData(data: Record<string, unknown> | null, names: Record<string, string>): Detail[] {
  if (!data) return [];
  if (isChange(data)) return [{ label: "Value", from: show(data.from, names), to: show(data.to, names) }];
  return Object.entries(data).flatMap(([key, v]) => {
    if (isChange(v)) return JSON.stringify(v.from) === JSON.stringify(v.to) ? [] : [{ label: label(key), from: show(v.from, names), to: show(v.to, names) }];
    return Array.isArray(v) && !v.length ? [] : [{ label: label(key), to: show(v, names) }];
  });
}
