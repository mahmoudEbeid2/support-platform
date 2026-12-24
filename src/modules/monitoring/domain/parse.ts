import { distinct } from "../dns-values";

export interface DomainData {
  expiresAt: Date;
  /** EPP codes in camelCase, or our own words for .tr. */
  statuses: string[];
  /** Null when the registry doesn't say. */
  transferLocked: boolean | null;
  nameservers: string[];
  registrar: string | null;
  /** IANA's number for it. Stays the same when the company changes its name. */
  registrarId: string | null;
  registrarUrl: string | null;
  /** The company that sold it for the registrar. Null: none is published. Undefined: we couldn't ask. */
  reseller?: string | null;
}

/** The registry answered, and the domain isn't registered. */
export class NotRegisteredError extends Error {
  override name = "NotRegisteredError";
  constructor(domain: string) {
    super(`${domain} is not registered`);
  }
}

const hosts = (list: string[]) => distinct(list.map((h) => h.trim().toLowerCase().replace(/\.$/, "")).filter(Boolean)).sort();

const text = (v: unknown) => (typeof v === "string" && /[^\s-]/.test(v) ? v.trim() : null);

/** Only http(s): it becomes a link on our pages. Some registries give the registrar's RDAP server, which isn't for people. */
const webUrl = (v: unknown) => {
  const url = text(v);
  return url && /^https?:\/\/(?!rdap\.)/i.test(url) && URL.canParse(url) ? url : null;
};

function date(value: string | undefined) {
  const d = new Date(value ?? "");
  if (Number.isNaN(d.getTime())) throw new Error("The answer has no expiry date");
  return d;
}

/** Statuses that take the site offline, or soon will. */
export const isBadStatus = (s: string) => /^(clientHold|serverHold|redemptionPeriod|pendingDelete|pendingRestore)$|^(suspended|frozen)\b/i.test(s);

const isLock = (s: string) => /^(client|server)TransferProhibited$/i.test(s);

interface Entity {
  roles?: string[];
  handle?: string;
  vcardArray?: [string, [string, unknown, string, unknown][]];
  publicIds?: { type?: string; identifier?: string }[];
  links?: { rel?: string; href?: string }[];
  entities?: Entity[];
}

/** Who sold the domain. The registry and the registrar both answer in this form. */
export function parseSellers(json: { entities?: Entity[] }): Pick<DomainData, "registrar" | "registrarId" | "registrarUrl"> & { reseller: string | null } {
  // The reseller can be inside the registrar.
  const all = (list: Entity[] | undefined): Entity[] => (Array.isArray(list) ? list.flatMap((e) => [e, ...all(e.entities)]) : []);
  const entities = all(json.entities);
  const find = (role: string) => entities.find((e) => e.roles?.some((r) => r.toLowerCase() === role));
  const card = (e: Entity | undefined, field: string) => e?.vcardArray?.[1]?.find((f) => f[0] === field)?.[3];
  const name = (e: Entity | undefined) => text(card(e, "fn")) ?? text(card(e, "org")) ?? text(e?.handle);
  const registrar = find("registrar");
  return {
    registrar: name(registrar),
    registrarId: text(registrar?.publicIds?.find((p) => /iana registrar id/i.test(p.type ?? ""))?.identifier),
    registrarUrl: webUrl(registrar?.links?.find((l) => l.rel === "about")?.href) ?? webUrl(card(registrar, "url")),
    reseller: name(find("reseller")),
  };
}

/** Where the registrar itself answers about this domain. */
export function registrarRdap(body: string): string | null {
  const { links } = JSON.parse(body) as { links?: { rel?: string; href?: string; type?: string }[] };
  const link = Array.isArray(links) ? links.find((l) => l.rel === "related" && l.type === "application/rdap+json")?.href : null;
  return link && /^https:/i.test(link) && URL.canParse(link) ? link : null;
}

/** "Reseller: Example Ltd", as ICANN describes it. */
const resellerLine = (raw: string) => text(raw.match(/^[ \t]*Reseller(?: Name)?[ .\t]*:[ \t]*(.+)$/im)?.[1]);

export function parseRdap(body: string, domain: string): DomainData {
  const json = JSON.parse(body) as {
    status?: string[];
    events?: { eventAction?: string; eventDate?: string }[];
    nameservers?: { ldhName?: string }[];
    entities?: Entity[];
  };
  if (!Array.isArray(json.events)) throw new Error(`Not an RDAP answer for ${domain}`);
  // "client transfer prohibited" → "clientTransferProhibited"
  const statuses = (json.status ?? []).map((s) => s.trim().toLowerCase().replace(/\s+(\w)/g, (_, c: string) => c.toUpperCase()));
  return {
    expiresAt: date(json.events.find((e) => e.eventAction === "expiration")?.eventDate),
    statuses,
    transferLocked: statuses.some(isLock),
    nameservers: hosts((json.nameservers ?? []).map((n) => n.ldhName ?? "")),
    ...parseSellers(json),
  };
}

/** whois.trabis.gov.tr: its own layout, with sections that start with `**`. */
export function parseTr(raw: string, domain: string): DomainData {
  if (/^No match found/im.test(raw)) throw new NotRegisteredError(domain);
  const field = (name: string) => raw.match(new RegExp(`^${name}[ .\\t]*:[ \\t]*(.*)$`, "im"))?.[1]?.trim() ?? "";
  const section = (name: string) => raw.match(new RegExp(`\\*\\* ${name}:[ \\t]*\\r?\\n([\\s\\S]*?)(?=\\r?\\n\\s*\\r?\\n|\\*\\*|$)`, "i"))?.[1] ?? "";
  const status = field("Domain Status");
  if (!status) throw new Error("Unknown answer from whois.trabis.gov.tr");
  const frozen = field("Frozen Status");
  const transfer = field("Transfer Status");
  const [, year, month, day] = field("Expires on").match(/(\d{4})-([A-Za-z]{3})-(\d{2})/) ?? [];
  return {
    expiresAt: date(year && `${day} ${month} ${year} 00:00:00 UTC`),
    statuses: [/^active$/i.test(status) ? "active" : `suspended (${status})`, ...(frozen && frozen !== "-" ? [`frozen (${frozen})`] : [])],
    transferLocked: transfer ? /\bLOCKED\b/i.test(transfer) && !/\b(NOT LOCKED|UNLOCKED)\b/i.test(transfer) : null,
    // "ns1.example.com.tr 1.2.3.4 2a00::1"
    nameservers: hosts(section("Domain Servers").split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0] ?? "")),
    registrar: text(section("Registrar").match(/^Organization Name[ \t]*:[ \t]*(.+)$/im)?.[1]),
    registrarId: null,
    registrarUrl: null,
    reseller: resellerLine(raw),
  };
}

/** whois.mynic.my: the common `Key: value` layout with EPP status codes. */
export function parseMy(raw: string, domain: string): DomainData {
  if (/is available for registration/i.test(raw)) throw new NotRegisteredError(domain);
  const all = (name: string) => [...raw.matchAll(new RegExp(`^${name}:[ \\t]*(.+)$`, "gim"))].map((m) => m[1]!.trim());
  if (!all("Domain Name").length) throw new Error("Unknown answer from whois.mynic.my");
  const statuses = all("Domain Status").map((s) => s.split(/\s+/)[0]!);
  return {
    expiresAt: date(all("Registry Expiry Date")[0]),
    statuses,
    transferLocked: statuses.some(isLock),
    nameservers: hosts(all("Name Server")),
    registrar: text(all("Registrar")[0]),
    registrarId: text(all("Registrar IANA ID")[0]),
    registrarUrl: webUrl(all("Registrar URL")[0]),
    reseller: resellerLine(raw),
  };
}
