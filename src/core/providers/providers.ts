import { getDomain } from "tldts";
import { fold, sameName } from "./same";

export { sameName };

/**
 * The names we show for registrars, hosts, DNS and email. To add one, add a line:
 * - `match`: on the company or network name, lower case and without accents ("Çizgi" → "cizgi")
 * - `asn`: networks of a host
 * - `servers`: machines of a host that rents its addresses from someone else: an IP, or the ending of the server's own name (reverse DNS)
 * - `ns`, `mx`: endings of nameservers and mail servers
 * - `proxy`: its addresses hide the real host
 * The first match wins. Clouds that carry other hosts' addresses are at the end.
 */
export interface Provider {
  name: string;
  match?: RegExp;
  asn?: number[];
  servers?: string[];
  ns?: (string | RegExp)[];
  mx?: (string | RegExp)[];
  proxy?: true;
  /** Where to log in or renew, when the registry gives no link. */
  url?: string;
}

export const PROVIDERS: Provider[] = [
  // Proxies and CDNs
  { name: "Cloudflare", match: /cloudflare/, asn: [13335, 209242], ns: ["ns.cloudflare.com"], mx: ["mx.cloudflare.net"], proxy: true, url: "https://dash.cloudflare.com" },
  { name: "Amazon CloudFront", match: /amazon-cf|cloudfront/, proxy: true },
  { name: "Fastly", match: /fastly/, asn: [54113], proxy: true },
  { name: "Sucuri", match: /sucuri/, asn: [30148], ns: ["sucuridns.com"], proxy: true },
  { name: "Imperva", match: /imperva|incapsula/, asn: [19551], proxy: true },
  { name: "DDoS-Guard", match: /ddos-guard/, asn: [57724], proxy: true },
  { name: "Bunny CDN", match: /bunny(cdn|way)/, asn: [200325], ns: ["bunny.net"], proxy: true },
  // Akamai owns Linode, and its addresses.
  { name: "Linode", match: /linode/, asn: [63949], ns: ["linode.com"], url: "https://cloud.linode.com" },
  { name: "Akamai", match: /akamai/, asn: [20940, 16625], ns: ["akam.net"], proxy: true },

  // Registrars and hosts
  { name: "GoDaddy", match: /godaddy|wild west domains/, asn: [26496], ns: ["domaincontrol.com"], mx: ["secureserver.net"], url: "https://www.godaddy.com" },
  { name: "Namecheap", match: /namecheap/, asn: [22612], ns: ["registrar-servers.com", "namecheaphosting.com"], mx: ["privateemail.com", "registrar-servers.com"], url: "https://www.namecheap.com" },
  { name: "Hostinger", match: /hostinger/, asn: [47583], ns: ["dns-parking.com", "main-hosting.eu", "hostinger.com"], mx: ["hostinger.com"], url: "https://hpanel.hostinger.com" },
  { name: "Tucows", match: /tucows/, url: "https://www.tucows.com" },
  { name: "Name.com", match: /^name\.com/, ns: ["name.com"], url: "https://www.name.com" },
  { name: "Porkbun", match: /porkbun/, ns: ["porkbun.com"], url: "https://porkbun.com" },
  { name: "Gandi", match: /gandi/, ns: ["gandi.net"], mx: ["gandi.net"], url: "https://www.gandi.net" },
  { name: "Dynadot", match: /dynadot/, ns: ["dynadot.com"], url: "https://www.dynadot.com" },
  { name: "eNom", match: /^enom/, ns: ["name-services.com"], url: "https://www.enom.com" },
  { name: "Network Solutions", match: /network solutions/, ns: ["worldnic.com"], url: "https://www.networksolutions.com" },
  { name: "PublicDomainRegistry", match: /pdr ltd|publicdomainregistry/, url: "https://publicdomainregistry.com" },
  { name: "MarkMonitor", match: /markmonitor/, ns: ["markmonitor.com"], url: "https://www.markmonitor.com" },
  { name: "IONOS", match: /ionos|1&1|1und1/, asn: [8560], ns: [/(^|\.)ui-dns\.(com|org|de|biz)$/], mx: [/(^|\.)(ionos|kundenserver)\.(com|de|co\.uk|es|fr)$/], url: "https://www.ionos.com" },
  { name: "Squarespace", match: /squarespace/, asn: [53831], ns: ["squarespacedns.com"], url: "https://account.squarespace.com" },
  { name: "Wix", match: /\bwix/, asn: [58182], ns: ["wixdns.net"], url: "https://www.wix.com" },
  { name: "Automattic (WordPress.com)", match: /automattic|wordpress/, asn: [2635], ns: ["wordpress.com"], url: "https://wordpress.com" },
  { name: "Shopify", match: /shopify/, asn: [62679], url: "https://www.shopify.com" },
  { name: "SiteGround", match: /siteground/, ns: ["siteground.net", "sgvps.net"], mx: ["mailspamprotection.com"], url: "https://www.siteground.com" },
  { name: "Bluehost", match: /bluehost/, ns: ["bluehost.com"], url: "https://www.bluehost.com" },
  { name: "HostGator", match: /hostgator/, ns: ["hostgator.com"], url: "https://www.hostgator.com" },
  { name: "Contabo", match: /contabo/, asn: [51167, 40021], ns: ["contabo.net"], url: "https://my.contabo.com" },
  { name: "Vultr", match: /vultr|constant company/, asn: [20473], ns: ["vultr.com"], url: "https://my.vultr.com" },
  { name: "Vercel", match: /vercel/, ns: ["vercel-dns.com"], url: "https://vercel.com" },
  { name: "Netlify", match: /netlify/, url: "https://app.netlify.com" },

  // Türkiye
  { name: "Natro", match: /natro|cizgi telekom/, asn: [34619], ns: ["natrohost.com", "natro.com"], mx: ["natrohost.com", "natro.com"], url: "https://www.natro.com" },
  { name: "İsimtescil", match: /isimtescil|^fbs (inc|bilisim)/, ns: ["isimtescil.net"], mx: ["isimtescil.net"], url: "https://www.isimtescil.net" },
  { name: "Turhost", match: /turhost/, ns: ["turhost.com"], mx: ["turhost.com"], url: "https://www.turhost.com" },
  { name: "TurkTicaret.Net", match: /turkticaret/, ns: ["turkticaret.net"], mx: ["turkticaret.net"], url: "https://www.turkticaret.net" },
  { name: "İHS Telekom", match: /\bihs telekom/, ns: ["ihs.com.tr"], mx: ["ihs.com.tr"], url: "https://www.ihs.com.tr" },
  { name: "Nics Telekom", match: /nics telekom/, url: "https://www.nicproxy.com" },
  { name: "Atak Domain", match: /atak domain/, ns: ["atakdomain.com"], url: "https://www.atakdomain.com" },
  { name: "Güzel Hosting", match: /guzel ?(\.net|hosting)|^gnet internet/, ns: ["guzelhosting.com"], url: "https://www.guzel.net.tr" },
  // Its servers are in networks of others, such as Alpha Internet Limited.
  { name: "Zume", match: /\bzume(dns)?\b/, servers: ["185.221.63.17", "zumedns.com"], ns: ["zumedns.com"], mx: ["zumedns.com"] },
  { name: "Radore", match: /radore/, asn: [42926], url: "https://www.radore.com" },
  { name: "METU (ODTÜ)", match: /^odtu gelistirme vakfi/ },

  // Malaysia
  { name: "Exabytes", match: /exa ?bytes|mschosting/, asn: [46015], ns: [/(^|\.)(exabytes|mschosting)\.(com|my|com\.my|network)$/], mx: [/(^|\.)(exabytes|mschosting)\.(com|my|com\.my|network)$/], url: "https://www.exabytes.my" },
  { name: "Shinjiru", match: /shinjiru/, ns: [/(^|\.)shinjiru\.(com|com\.my)$/], url: "https://www.shinjiru.com.my" },
  { name: "ServerFreak", match: /serverfreak|server freak/, url: "https://web.serverfreak.com" },
  { name: "WebNIC", match: /webnic|web commerce communications/, ns: ["webnic.cc"], url: "https://www.webnic.cc" },
  { name: "IPServerOne", match: /ip ?server ?one/, url: "https://www.ipserverone.com" },
  { name: "Integricity", match: /integricity/, url: "https://integricity.com" },

  // DNS or email only
  { name: "NS1", ns: ["nsone.net"] },
  { name: "DNSimple", match: /dnsimple/, ns: [/(^|\.)dnsimple(-edge)?\.(com|net|org)$/] },
  { name: "Zoho", match: /zoho/, mx: [/(^|\.)zoho(mail)?\.(com|eu|in|sa|jp|ca|com\.au|com\.cn)$/] },
  { name: "Yandex", match: /yandex/, ns: ["yandex.net"], mx: ["yandex.net", "yandex.ru"] },
  { name: "Titan", mx: ["titan.email"] },
  { name: "Proton Mail", mx: ["protonmail.ch"] },
  { name: "iCloud Mail", mx: ["icloud.com"] },
  { name: "Fastmail", mx: ["messagingengine.com"] },
  { name: "Rackspace Email", mx: ["emailsrvr.com"] },
  { name: "Mimecast", mx: [/(^|\.)mimecast\.[a-z.]+$/] },
  { name: "Proofpoint", mx: ["pphosted.com", "ppe-hosted.com"] },
  { name: "Google Workspace", mx: ["google.com", "googlemail.com"], url: "https://admin.google.com" },
  { name: "Microsoft 365", mx: ["outlook.com", "mx.microsoft"], url: "https://admin.microsoft.com" },

  // Only for accounts: nothing on a site tells about them
  { name: "Figma", url: "https://www.figma.com" },
  { name: "Canva", url: "https://www.canva.com" },
  { name: "Adobe", url: "https://account.adobe.com" },
  { name: "Dropbox", url: "https://www.dropbox.com" },
  { name: "GitHub", url: "https://github.com" },

  // Clouds that also announce the addresses of others
  { name: "Hetzner", match: /hetzner/, asn: [24940, 213230], ns: [/(^|\.)(hetzner|your-server|first-ns|second-ns)\.(com|de)$/], mx: ["your-server.de"], url: "https://www.hetzner.com" },
  { name: "OVH", match: /\bovh/, asn: [16276], ns: ["ovh.net", "anycast.me", "ovh.ca"], mx: ["ovh.net", "ovh.ca"], url: "https://www.ovhcloud.com" },
  { name: "DigitalOcean", match: /digital ?ocean/, asn: [14061], ns: ["digitalocean.com"], url: "https://cloud.digitalocean.com" },
  { name: "Google", match: /\bgoogle|\bgoogl-/, asn: [15169, 396982], ns: ["googledomains.com", "google.com"], url: "https://console.cloud.google.com" },
  { name: "Microsoft", match: /microsoft/, asn: [8075], ns: [/(^|\.)azure-dns\.(com|net|org|info)$/], url: "https://portal.azure.com" },
  { name: "Amazon", match: /amazon/, asn: [16509, 14618], ns: [/\.awsdns-\d+\.[a-z.]+$/], mx: ["amazonaws.com", "awsapps.com"], url: "https://console.aws.amazon.com" },
];

const ends = (host: string, list: (string | RegExp)[] | undefined) =>
  list?.some((e) => (typeof e === "string" ? host === e || host.endsWith(`.${e}`) : e.test(host))) ?? false;

/* ---------- What we saw → a name ---------- */

export const registrarName = (raw: string) => PROVIDERS.find((p) => p.match?.test(fold(raw)))?.name ?? raw;

export interface IpOwner {
  org: string | null;
  /** The name of the address range, such as `HOSTINGER-HOSTING`. */
  network: string | null;
  asn: number | null;
  asName: string | null;
  country: string | null;
  /** The address itself, and the name its server gives itself: "web2.bhx.zumedns.com". */
  ip?: string;
  server?: string | null;
}

/** Whose machine it is, when we know. Then the owner's name, then the network that carries it: a host's customer can own the range on paper. */
export function hostOf(ip: IpOwner): { name: string; proxy: boolean } | null {
  const text = fold(`${ip.org ?? ""}\n${ip.network ?? ""}`);
  const found =
    PROVIDERS.find((p) => p.servers?.some((s) => s === ip.ip || (ip.server && ends(ip.server, [s])))) ??
    // Its addresses say Akamai, and only the network number tells.
    PROVIDERS.find((p) => p.name === "Linode" && ip.asn !== null && p.asn!.includes(ip.asn)) ??
    PROVIDERS.find((p) => p.match && text.split("\n").some((t) => p.match!.test(t))) ??
    PROVIDERS.find((p) => ip.asn !== null && p.asn?.includes(ip.asn)) ??
    PROVIDERS.find((p) => ip.asName && p.match?.test(fold(ip.asName)));
  if (found) return { name: found.name, proxy: found.proxy ?? false };
  const name = ip.org ?? ip.asName ?? ip.network;
  return name ? { name, proxy: false } : null;
}

export const OWN_DNS = "Own nameservers";
export const OWN_MAIL = "Own mail server";
export const NO_MAIL = "None";

function byHost(hosts: string[], field: "ns" | "mx", domain: string, own: string) {
  for (const h of hosts) {
    const found = PROVIDERS.find((p) => ends(h, p[field]));
    if (found) return found.name;
  }
  const site = getDomain(hosts[0]!) ?? hosts[0]!;
  return site === domain ? own : site;
}

export const dnsName = (nameservers: string[], domain: string) => (nameservers.length ? byHost(nameservers, "ns", domain, OWN_DNS) : null);

/** From "10 mail.example.com". No records means no email, which is an answer too. */
export function emailName(mx: string[], domain: string) {
  const hosts = mx
    .map((r) => r.split(" "))
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .flatMap(([, host]) => (host ? [host] : []));
  return hosts.length ? byHost(hosts, "mx", domain, OWN_MAIL) : NO_MAIL;
}

/* ---------- Names typed by hand ---------- */

/** "godaddy" → "GoDaddy", so the filters don't list it twice. Other names stay as typed. */
export const tidyName = (typed: string) => PROVIDERS.find((p) => sameName(p.name, typed))?.name ?? typed;
export const providerUrl = (name: string | null) => PROVIDERS.find((p) => p.name === name)?.url ?? null;
export type ProviderKind = "registrar" | "hosting" | "dns" | "email";
const FIELD = { registrar: "match", hosting: "match", dns: "ns", email: "mx" } as const;
/** Suggestions for the forms. */
export const knownNames = (kind: ProviderKind) =>
  PROVIDERS.filter((p) => p[FIELD[kind]] && !(kind === "hosting" && p.proxy)).map((p) => p.name).sort((a, b) => a.localeCompare(b));
/** All of them, with where to log in. For the form of an account. */
export const allProviders = () => PROVIDERS.map((p) => ({ name: p.name, url: p.url ?? null })).sort((a, b) => a.name.localeCompare(b.name));

/** Who runs what for a site, the likeliest name first. Empty: nobody knows. */
export type ProviderNames = Record<ProviderKind, string[]>;
