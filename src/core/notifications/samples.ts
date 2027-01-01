import { eventDef, kindDefs } from "@/registry";
import { renderEvent } from "@/core/events/service";
import type { EventRecord, Severity } from "@/core/modules/types";
import { pagesPayload } from "@/core/pages/findings";
import { TYPE_LABELS, type NewsCategory } from "./categories";
import { inviteEmail, resetEmail, shareEmail, signInEmail, testEmail } from "./email/direct";
import { eventEmail } from "./email/event-email";
import type { Email } from "./email/template";
import { appUrl } from "./send";

/** Made-up news, for the preview of the emails and for tests to real people. It goes through the same code as the real ones. */
export interface Sample {
  key: string;
  label: string;
  module: string;
  type: string;
  payload: (site: SampleSite, now: Date) => Record<string, unknown>;
  /** Only for the preview. */
  previewOnly?: true;
  /** It reaches other people, but its email looks like another one. */
  noPreview?: true;
}
export type SampleSite = { id: string; name: string; domain: string };
export const DEMO_SITE: SampleSite = { id: "00000000-0000-4000-8000-000000000000", name: "Eurovet", domain: "eurovet.com.tr" };

const ago = (now: Date, minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const check = (name: string, cause: string, minutes: number) => (_: SampleSite, now: Date) => ({ check: name, cause, since: ago(now, minutes) });
const ticket = (extra: Record<string, unknown>) => (s: SampleSite) => ({ ticketId: DEMO_SITE.id, number: 12, title: "The contact form doesn't send", site: s.name, domain: s.domain, priority: "high", status: "new", assignee: "Basma", ...extra });

export const SAMPLES: Sample[] = [
  { key: "down", label: "A site is down", module: "monitoring", type: "monitoring.site_down", payload: (_, now) => ({ check: "http", cause: "The site answers with HTTP 500", attempts: 3, since: ago(now, 4) }) },
  { key: "up", label: "A site is back", module: "monitoring", type: "monitoring.site_up", payload: (_, now) => ({ since: ago(now, 21), until: ago(now, 4) }), previewOnly: true },
  { key: "slow", label: "A site is slow", module: "monitoring", type: "monitoring.check_failing", payload: check("slow", "The homepage took 8.2 seconds, 3 times in a row", 15) },
  { key: "expiry", label: "Something expires", module: "monitoring", type: "monitoring.expiry_urgent", payload: (s, now) => ({ kind: "domain", id: s.domain, name: s.domain, source: "rdap", expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(), daysLeft: 7, expired: false, renewAt: { registrar: "Natro", payAt: "Natro" } }) },
  { key: "dns", label: "DNS changed", module: "monitoring", type: "monitoring.check_failing", payload: check("dns_a", "The address changed from 192.0.2.10 to 198.51.100.7", 60) },
  {
    key: "content", label: "Something is wrong on the pages", module: "monitoring", type: "monitoring.check_failing",
    payload: (s, now) => ({
      ...check("contact", "Two pages show another email address", 90)(s, now),
      ...pagesPayload(["contact", "about"].map((slug, i) => ({ url: `https://${s.domain}/${slug}`, object: { type: "post" as const, id: 40 + i, root: `https://${s.domain}` }, found: `info@old.example`, expected: `info@${s.domain}` }))),
    }),
  },
  { key: "staging", label: "A staging site is down", module: "links", type: "links.staging_down", payload: (s) => ({ siteId: s.id, linkId: DEMO_SITE.id, name: "Staging", reason: "The site answers with HTTP 503" }) },
  { key: "mailbox", label: "A mailbox is almost full", module: "vault", type: "vault.mailbox_full", payload: (s) => ({ address: `info@${s.domain}`, percent: 92, used: 920, limit: 1000, mailboxId: DEMO_SITE.id }) },
  { key: "mailbox_cleaned", label: "A mailbox was cleaned up", module: "vault", type: "vault.mailbox_cleaned", payload: (s) => ({ address: `info@${s.domain}`, mailboxId: DEMO_SITE.id, who: "Amr", detail: "1,240 messages, 3.2 GB (Spam + older than 2 years), moved to Trash, Spam and Trash deleted for good", state: "done", error: null, problems: 0, freedMb: 410, usedMb: 510, limitMb: 1000 }) },
  { key: "site_cleaned", label: "Mailboxes of a site were cleaned up", module: "vault", type: "vault.site_cleaned", payload: (s) => ({ who: "Amr", mailboxes: 2, what: "Spam + older than 2 years", how: "moved to Trash, Spam and Trash deleted for good", messages: 1240, bytes: 3_400_000_000, freed: 430_000_000, cancelled: false, list: [`info@${s.domain}: 1,000 messages, 2.9 GB`, `sales@${s.domain}: 240 messages, 300 MB`], problems: [] }) },
  { key: "policy_run", label: "A cleanup policy ran", module: "vault", type: "vault.policy_run", payload: (s) => ({ policy: "Empty Spam older than 30 days", every: "weekly", dry: false, cancelled: false, text: "9,210 messages, 4.1 GB freed on 18 mailboxes", mailboxes: 18, sites: 9, messages: 9210, bytes: 4_400_000_000, freed: 4_400_000_000, movedMb: 0, failed: 1, skipped: 2, more: 0, problems: [`old@${s.domain}: Wrong username or password`], error: null }) },
  { key: "mailbox_login", label: "A mailbox password stopped working", module: "vault", type: "vault.mailbox_login", payload: (s) => ({ address: `info@${s.domain}`, mailboxId: DEMO_SITE.id }) },
  { key: "mail_listed", label: "Emails are on a blocklist", module: "vault", type: "vault.mail_listed", payload: (s) => ({ target: s.domain, kind: "domain", lists: ["Spamhaus DBL"], spamhaus: true, sites: 1, siteId: s.id, mailboxId: DEMO_SITE.id }) },
  { key: "review", label: "A design waits for a review", module: "links", type: "links.review_requested", payload: (s) => ({ siteId: s.id, linkId: DEMO_SITE.id, name: "Homepage", number: 3, who: "Amr", note: "A new header" }), noPreview: true },
  ...(["design", "content", "domain", "other"] as const).map((type): Sample => ({ key: `ticket_${type}`, label: `New ticket: ${TYPE_LABELS[type].toLowerCase()}`, module: "tickets", type: "tickets.ticket_update", payload: ticket({ ticketType: type, title: "A test ticket", updates: [{ what: "Amr opened", text: "Nothing to do here." }] }), noPreview: true })),
  { key: "ticket", label: "New ticket: technical", module: "tickets", type: "tickets.ticket_update", payload: ticket({ ticketType: "technical", updates: [{ what: "Amr opened", text: "Nothing arrives since this morning." }] }) },
  { key: "ticket_urgent", label: "Urgent ticket: technical", module: "tickets", type: "tickets.ticket_update", payload: ticket({ ticketType: "technical", priority: "urgent", updates: [{ what: "Amr opened", text: "The checkout is broken." }] }) },
  { key: "ticket_ar", label: "Reply in Arabic", module: "tickets", type: "tickets.ticket_update", payload: ticket({ title: "النموذج لا يرسل", updates: [{ what: "رد من عمرو", text: "تم إصلاح المشكلة، برجاء المراجعة." }] }), previewOnly: true },
  { key: "mention", label: "Someone is mentioned in the chat", module: "chat", type: "chat.mentioned", payload: (s) => ({ who: "Amr", channel: `#${s.name}`, text: "Can you look at the footer?", siteId: s.id, seq: 1, messageId: DEMO_SITE.id }) },
  { key: "vault", label: "Someone opened many passwords", module: "vault", type: "vault.limit", payload: () => ({ who: "amr@example.com" }) },
  { key: "job", label: "The monitor has a problem", module: "core", type: "job.stale", payload: (_, now) => ({ label: "Uptime checks", lastSuccessAt: ago(now, 40), staleAfterMinutes: 15 }) },
  { key: "summary", label: "Summary after the quiet hours", module: "core", type: "news.summary", payload: (s, now) => ({ items: [{ title: `🟡 ${s.name} is slow`, at: ago(now, 300) }, { title: `🟢 ${s.name} is back after 12 minutes`, at: ago(now, 120) }] }), previewOnly: true },
];

/** The kind of news a sample stands for. Tickets and mentions send theirs without the rules of the event. */
const KINDS: Record<string, string> = { mention: "chat.mention" };
export function sampleNews(s: Sample, site: SampleSite, now = new Date()) {
  const def = eventDef(s.module, s.type)!;
  const payload = s.payload(site, now);
  const severity: Severity = s.key === "ticket_urgent" ? "critical" : typeof def.severity === "function" ? def.severity(payload) : def.severity;
  const kind = KINDS[s.key] ?? (s.key.startsWith("ticket") ? "tickets.created" : undefined) ?? (typeof def.kind === "function" ? def.kind(payload) : def.kind);
  const aboutSite = !["job", "vault", "summary"].includes(s.key);
  return { payload, severity, kind, category: kindDefs.get(kind ?? "")?.category as NewsCategory | undefined, permission: def.readPermission, event: { id: DEMO_SITE.id, type: s.type, severity, payload, createdAt: now, site: aboutSite ? site : null } satisfies EventRecord };
}

export interface SampleContext { to: string; by: string; workspace: string; timezone: string }

export function sampleEventEmail(s: Sample, site: SampleSite, c: SampleContext, now = new Date()): Email {
  const { event } = sampleNews(s, site, now);
  return eventEmail(s.module, event, renderEvent(s.module, event, c.timezone), { ...c, link: appUrl, reason: "The rule that sends it" });
}

/** Every email we send, with sample data. The links in them go nowhere real. */
export function sampleEmails(c: SampleContext, now = new Date()): { key: string; label: string; email: Email }[] {
  const href = appUrl("/login");
  return [
    ...SAMPLES.filter((s) => !s.noPreview).map((s) => ({ key: s.key, label: s.label, email: sampleEventEmail(s, DEMO_SITE, c, now) })),
    { key: "invite", label: "Invitation", email: inviteEmail({ ...c, days: 7, href }) },
    { key: "sign_in", label: "Sign-in link", email: signInEmail({ ...c, minutes: 15, href }) },
    { key: "reset", label: "Password reset", email: resetEmail({ ...c, minutes: 60, href }) },
    { key: "share", label: "Shared login", email: shareEmail({ ...c, until: "29 Dec 10:00", href }) },
    { key: "test", label: "Test email", email: testEmail({ ...c, provider: "SMTP" }) },
  ];
}
