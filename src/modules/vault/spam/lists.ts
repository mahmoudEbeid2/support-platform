import type { MailDns } from "./dns";
import type { ListState } from "./words";

interface List {
  name: string;
  of: "ip" | "domain";
  zone: string;
  /** Always on the list. When this one isn't, the list doesn't answer us. */
  test: string;
  /** Codes of the answer to what it means. Null: it isn't a listing. */
  read(code: string): string | null;
  link(target: string): string;
}

const last = (code: string) => Number(code.split(".")[3]);
const only2 = (meaning: string) => (code: string) => (code === "127.0.0.2" ? meaning : null);
const q = encodeURIComponent;

/** SORBS isn't here: it was closed for good in June 2024. */
export const LISTS: List[] = [
  {
    name: "Spamhaus ZEN", of: "ip", zone: "zen.spamhaus.org", test: "2.0.0.127", link: (t) => `https://check.spamhaus.org/results/?query=${q(t)}`,
    read: (c) => {
      const n = c.startsWith("127.0.0.") ? last(c) : 0;
      return n === 2 ? "It was seen sending spam." : n === 3 ? "It sends emails that look like spam." : n >= 4 && n <= 7 ? "The server may be hacked, or sends without its owner knowing." : n === 9 ? "The whole network belongs to spammers." : n === 10 || n === 11 ? "The address is not meant to send emails by itself." : null;
    },
  },
  { name: "Barracuda", of: "ip", zone: "b.barracudacentral.org", test: "2.0.0.127", link: () => "https://www.barracudacentral.org/rbl/removal-request", read: only2("Barracuda filters saw spam from it.") },
  { name: "SpamCop", of: "ip", zone: "bl.spamcop.net", test: "2.0.0.127", link: (t) => `https://www.spamcop.net/bl.shtml?${q(t)}`, read: only2("People reported spam from it. It leaves the list by itself a day after the last report.") },
  { name: "UCEPROTECT", of: "ip", zone: "dnsbl-1.uceprotect.net", test: "2.0.0.127", link: (t) => `https://www.uceprotect.net/en/rblcheck.php?ipr=${q(t)}`, read: only2("It wrote to a trap address. It leaves the list by itself after 7 days, so don't pay for it.") },
  { name: "PSBL", of: "ip", zone: "psbl.surriel.com", test: "2.0.0.127", link: (t) => `https://psbl.org/listing?ip=${q(t)}`, read: only2("It wrote to a trap address.") },
  {
    name: "Spamhaus DBL", of: "domain", zone: "dbl.spamhaus.org", test: "dbltest.com", link: (t) => `https://check.spamhaus.org/results/?query=${q(t)}`,
    read: (c) => {
      const n = c.startsWith("127.0.1.") ? last(c) : 0;
      return n === 2 ? "The domain was seen in spam." : n === 4 ? "The domain is used for phishing." : n === 5 || n === 6 ? "The domain spreads malware." : n >= 102 && n <= 106 ? "The site was hacked and is used for spam. Clean it first." : null;
    },
  },
  // Bits: 8 phishing, 16 malware, 64 abuse, 128 hacked. 1 means that they don't answer this resolver.
  { name: "SURBL", of: "domain", zone: "multi.surbl.org", test: "test.surbl.org", link: () => "https://surbl.org/surbl-analysis", read: (c) => (c.startsWith("127.0.0.") && last(c) & 0b11011000 ? "Links to the domain were seen in spam, phishing or malware." : null) },
  // Bits: 2 black, 4 grey, 8 red. Grey only means that they send newsletters.
  { name: "URIBL", of: "domain", zone: "multi.uribl.com", test: "test.uribl.com", link: (t) => `https://admin.uribl.com/?section=lookup&query=${q(t)}`, read: (c) => (c.startsWith("127.0.0.") && last(c) & 0b1010 ? "Links to the domain were seen in spam." : null) },
];
export const isSpamhaus = (list: string) => list.startsWith("Spamhaus");

/** Not about the target: "you ask through a public resolver", "too many questions", "typing error". Any other address is a resolver that makes things up. */
const isRefusal = (code: string) => /^127\.255\.255\./.test(code) || code === "127.0.0.1" || code === "127.0.1.255" || !code.startsWith("127.");

type Answer = { state: "clean" } | { state: "refused" } | { state: "listed"; meaning: string };
function understand(list: List, codes: string[]): Answer {
  const meaning = codes.map(list.read).find((m) => m !== null);
  if (meaning) return { state: "listed", meaning };
  // Such as grey on URIBL: on the list, but not a problem.
  return codes.length && codes.every(isRefusal) ? { state: "refused" } : { state: "clean" };
}

/** Asks the lists. Keep one for a whole run: it finds out only once how each list answers us. `key`: of Spamhaus DQS. */
export function blocklists(dns: MailDns, key = "") {
  const ways = new Map<string, Promise<boolean | null>>();
  const zoneOf = (l: List) => (key && isSpamhaus(l.name) ? `${key}.${l.zone.replace(".spamhaus.org", "")}.dq.spamhaus.net` : l.zone);
  const ask = async (l: List, name: string, own: boolean) => understand(l, await dns.list(`${name}.${zoneOf(l)}`, l.zone, own));
  /** Through the resolver of this machine, or else our own questions to the servers of the list. Null: neither works. */
  const way = (l: List) => {
    const known = ways.get(l.name);
    if (known) return known;
    const find = (async () => {
      for (const own of key && isSpamhaus(l.name) ? [false] : [false, true]) if ((await ask(l, l.test, own).catch(() => null))?.state === "listed") return own;
      return null;
    })();
    ways.set(l.name, find);
    return find;
  };
  return async (kind: "ip" | "domain", target: string): Promise<ListState[]> => {
    const name = kind === "ip" ? target.split(".").reverse().join(".") : target;
    return Promise.all(LISTS.filter((l) => l.of === kind).map(async (l): Promise<ListState> => {
      const own = await way(l);
      const answer = own === null ? null : await ask(l, name, own).catch(() => null);
      if (answer?.state === "listed") return { list: l.name, target, state: "listed", meaning: answer.meaning, link: l.link(target) };
      return { list: l.name, target, state: answer?.state === "clean" ? "clean" : "unknown" };
    }));
  };
}
