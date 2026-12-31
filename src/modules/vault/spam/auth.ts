import { createPublicKey } from "node:crypto";
import { getDomain } from "tldts";
import { emailName, NO_MAIL, OWN_MAIL } from "@/core/providers/providers";
import type { MailSettings } from "../login/words";
import type { MailDns } from "./dns";
import { MAX_LOOKUPS, readSpf, suggestSpf } from "./spf";
import type { AuthItem, SpamTest } from "./words";

interface Sender { name: string; hosts: RegExp; include: string; selectors: string[] }
/** The big ones send from many addresses, so it is their name that has to be in the SPF record. */
const SENDERS: Sender[] = [
  { name: "Google", hosts: /(^|\.)(gmail|googlemail|google)\.com$/, include: "_spf.google.com", selectors: ["google"] },
  { name: "Microsoft", hosts: /(^|\.)(office365|outlook)\.com$/, include: "spf.protection.outlook.com", selectors: ["selector1", "selector2"] },
  { name: "Zoho", hosts: /(^|\.)zoho\.(com|eu|in)$/, include: "zohomail.com", selectors: ["zoho", "zmail"] },
  { name: "Yandex", hosts: /(^|\.)yandex\.(com|ru|net)$/, include: "_spf.yandex.net", selectors: ["mail"] },
  { name: "Hostinger", hosts: /(^|\.)hostinger\.com$/, include: "_spf.mail.hostinger.com", selectors: ["hostingermail-a", "hostingermail-b", "hostingermail-c"] },
  { name: "Titan", hosts: /(^|\.)titan\.email$/, include: "spf.titan.email", selectors: ["titan1", "titan2"] },
  { name: "Namecheap", hosts: /(^|\.)privateemail\.com$/, include: "spf.privateemail.com", selectors: ["default"] },
  { name: "iCloud", hosts: /(^|\.)me\.com$/, include: "icloud.com", selectors: ["sig1"] },
  { name: "Fastmail", hosts: /(^|\.)fastmail\.com$/, include: "spf.messagingengine.com", selectors: ["fm1", "fm2", "fm3"] },
];
export const senderOf = (host: string) => SENDERS.find((s) => s.hosts.test(host)) ?? null;

export interface AuthInput { box: Pick<MailSettings, "address" | "incomingHost" | "outgoingHost">; ip: string | null; test: SpamTest | null; dns: MailDns }

const off = (key: AuthItem["key"]): AuthItem => ({ key, tone: "off", text: "DNS didn't answer, so this couldn't be checked." });
const tags = (record: string) => Object.fromEntries(record.split(";").map((t) => t.split(/=(.*)/s).slice(0, 2).map((x) => x.trim())).filter((t) => t.length === 2 && t[0]).map(([k, v]) => [k!.toLowerCase(), v!]));

async function spf({ box, ip, dns }: AuthInput, domain: string): Promise<AuthItem> {
  const sender = senderOf(box.outgoingHost);
  const found = await readSpf(domain, ip, dns);
  const { records, lookups, all, includes, broken } = found;
  const add = sender ? `include:${sender.include}` : ip ? `ip4:${ip}` : null;
  const allowed = found.result === "pass" || (!!sender && includes.includes(sender.include));
  const record = { type: "TXT" as const, name: domain, value: suggestSpf(records, allowed ? null : add, broken) };
  const who = sender ? `the servers of ${sender.name}` : ip ? `the server that sends (${ip})` : "the server that sends";
  if (!records.length) return { key: "spf", tone: "bad", text: "There is no SPF record, so anyone can send in the name of this domain.", record };
  if (records.length > 1) return { key: "spf", tone: "bad", text: `There are ${records.length} SPF records, and only one may exist. Put them together and delete the others.`, record };
  if (broken.length) return { key: "spf", tone: "bad", text: `It includes ${broken.join(", ")}, which has no SPF record. That breaks the whole record.`, record };
  if (lookups > MAX_LOOKUPS) return { key: "spf", tone: "bad", text: `It needs ${lookups} DNS lookups, and ${MAX_LOOKUPS} is the most. Take out the includes that nobody uses any more.` };
  if (!sender && !ip) return { key: "spf", tone: "off", text: "There is a record, but we don't know which server sends." };
  if (!allowed) return { key: "spf", tone: "bad", text: `The SPF record doesn't allow ${who}.`, record };
  if (all === null || all === "+" || all === "?") return { key: "spf", tone: "warn", text: all === "+" ? "It ends with +all, which allows everyone." : "It doesn't end with ~all or -all, so it stops nobody.", record };
  return { key: "spf", tone: "ok", text: `Allows ${who}.` };
}

/** Why a key can't be used. Null: it is fine. */
export function dkimProblem(record: string): string | null {
  const t = tags(record);
  if (t.v && t.v.toUpperCase() !== "DKIM1") return "isn't a DKIM record";
  const key = (t.p ?? "").replace(/\s+/g, "");
  if (!key) return "is switched off: the key is empty";
  try {
    if (t.k === "ed25519") return Buffer.from(key, "base64").length === 32 ? null : "is damaged";
    const bits = createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }).asymmetricKeyDetails?.modulusLength ?? 0;
    return bits < 1024 ? `is too short (${bits} bits)` : null;
  } catch {
    return "is damaged, maybe cut off when it was copied";
  }
}

async function dkim({ box, test, dns }: AuthInput, domain: string): Promise<AuthItem> {
  const sender = senderOf(box.outgoingHost);
  // The one a real email had comes first.
  const seen = test?.selector && (!test.dkimDomain || test.dkimDomain === domain) ? [test.selector] : [];
  const selectors = [...new Set([...seen, ...(sender?.selectors ?? []), "default"])];
  let wrong: string | null = null;
  for (const s of selectors) {
    const record = (await dns.txt(`${s}._domainkey.${domain}`)).find((r) => /(^|;)\s*(p|v=dkim1)/i.test(r));
    if (!record) continue;
    const problem = dkimProblem(record);
    if (!problem) return { key: "dkim", tone: test?.dkim === "fail" ? "bad" : "ok", text: test?.dkim === "fail" ? `There is a key at ${s}._domainkey, but the signature of the last test email didn't fit it. Copy the key from the server again.` : `There is a valid key at ${s}._domainkey.` };
    wrong ??= `The key at ${s}._domainkey ${problem}.`;
  }
  // Only the server that signs knows the key.
  const how = sender ? `Turn on DKIM at ${sender.name}. It shows the record to add.` : "In cPanel, open Email Deliverability and press Repair or Manage. It shows the record to add.";
  if (wrong) return { key: "dkim", tone: "bad", text: `${wrong} ${how}` };
  return { key: "dkim", tone: "bad", text: `No DKIM key was found at ${selectors.map((s) => `${s}._domainkey`).join(", ")}. ${how}` };
}

async function dmarc({ test, dns }: AuthInput, domain: string, others: AuthItem[]): Promise<AuthItem> {
  const read = async (d: string) => (await dns.txt(`_dmarc.${d}`)).filter((r) => /^v=DMARC1\b/i.test(r.trim()));
  const root = getDomain(domain) ?? domain;
  let from = domain;
  let found = await read(domain);
  if (!found.length && root !== domain) [from, found] = [root, await read(root)];
  const record = (policy: string) => ({ type: "TXT" as const, name: `_dmarc.${root}`, value: `v=DMARC1; p=${policy}; rua=mailto:postmaster@${root}` });
  if (!found.length) return { key: "dmarc", tone: "bad", text: "There is no DMARC record. Google and Yahoo want one.", record: record("none") };
  if (found.length > 1) return { key: "dmarc", tone: "bad", text: "There is more than one DMARC record, so none of them counts. Keep one." };
  const t = tags(found[0]!);
  const policy = ((from !== domain && t.sp) || t.p || "").toLowerCase();
  if (!["none", "quarantine", "reject"].includes(policy)) return { key: "dmarc", tone: "bad", text: "The DMARC record has no valid policy.", record: record("none") };
  const says = { none: "none: it only watches", quarantine: "quarantine: fakes go to spam", reject: "reject: fakes are refused" }[policy as "none"];
  // A real email knows it best. Otherwise SPF or DKIM of the same domain is enough.
  const aligned = test?.dmarc ? test.dmarc === "pass" : others.some((i) => (i.key === "spf" || i.key === "dkim") && (i.tone === "ok" || i.tone === "warn"));
  if (!aligned) return { key: "dmarc", tone: "bad", text: `Policy ${says}. But neither SPF nor DKIM fits this domain, so its own emails fail. Fix those first.` };
  return policy === "none" ? { key: "dmarc", tone: "ok", text: `Policy ${says}. When the emails of the domain pass for some weeks, change it to quarantine.` } : { key: "dmarc", tone: "ok", text: `Policy ${says}. It fits SPF or DKIM.` };
}

async function ptr({ box, ip, dns }: AuthInput): Promise<AuthItem> {
  const sender = senderOf(box.outgoingHost);
  if (sender) return { key: "ptr", tone: "ok", text: `${sender.name} takes care of it.` };
  if (!ip) return { key: "ptr", tone: "off", text: "We don't know which address sends." };
  const names = await dns.ptr(ip);
  const record = { type: "PTR" as const, name: ip, value: box.outgoingHost };
  if (!names.length) return { key: "ptr", tone: "bad", text: `${ip} has no reverse DNS. Only the company of the server can add it.`, record };
  for (const name of names.slice(0, 5)) if ((await dns.a(name)).includes(ip)) return { key: "ptr", tone: "ok", text: `${ip} is ${name}, and back.` };
  return { key: "ptr", tone: "warn", text: `${ip} says it is ${names[0]}, but that name doesn't point back to it.` };
}

async function mx({ box, dns }: AuthInput, domain: string): Promise<AuthItem> {
  const found = await dns.mx(domain);
  const record = box.incomingHost ? { type: "MX" as const, name: domain, value: `10 ${box.incomingHost}` } : undefined;
  if (!found.length) return { key: "mx", tone: "bad", text: "There is no MX record, so no email can arrive.", ...(record && { record }) };
  if (!box.incomingHost) return { key: "mx", tone: "ok", text: `Emails go to ${found[0]!.exchange}.` };
  const root = (h: string) => getDomain(h) ?? h;
  const ofDomain = (h: string) => root(h) === root(domain);
  const company = (h: string) => { const n = emailName([`10 ${h}`], domain); return n === OWN_MAIL || n === NO_MAIL ? null : n; };
  const theirs = company(found[0]!.exchange);
  if (found.some((m) => m.exchange === box.incomingHost || (!ofDomain(m.exchange) && root(m.exchange) === root(box.incomingHost))) || (theirs && theirs === company(box.incomingHost)) || (theirs && senderOf(box.incomingHost)?.name === theirs.split(" ")[0])) return { key: "mx", tone: "ok", text: `Emails go to ${found[0]!.exchange}, where the mailbox is.` };
  const here = await dns.a(box.incomingHost);
  const there = (await Promise.all(found.slice(0, 5).map((m) => dns.a(m.exchange)))).flat();
  if (here.some((ip) => there.includes(ip))) return { key: "mx", tone: "ok", text: `Emails go to ${found[0]!.exchange}, the same server as the mailbox.` };
  return { key: "mx", tone: "warn", text: `Emails go to ${found[0]!.exchange}, but this mailbox is on ${box.incomingHost}. That is only fine when a spam filter is in between.` };
}

/** SPF, DKIM, DMARC, reverse DNS and MX. One that can't be asked doesn't stop the others. */
export async function checkAuth(input: AuthInput): Promise<AuthItem[]> {
  const domain = input.box.address.split("@")[1]!;
  const [a, b, d, e] = await Promise.all([spf(input, domain).catch(() => off("spf")), dkim(input, domain).catch(() => off("dkim")), ptr(input).catch(() => off("ptr")), mx(input, domain).catch(() => off("mx"))]);
  return [a, b, await dmarc(input, domain, [a, b]).catch(() => off("dmarc")), d, e];
}
