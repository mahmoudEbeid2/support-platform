import type { IncomingType } from "./constants";

/** Runs in the browser only: what someone pasted is never sent or kept. */

export interface PastedMailbox {
  address: string;
  username: string;
  password: string;
  incomingType: IncomingType;
  incomingHost: string;
  incomingPort: number | null;
  outgoingHost: string;
  outgoingPort: number | null;
}

type Slot = "address" | "username" | "password" | "incoming" | "outgoing" | "imap" | "pop3" | "smtp";
const LABELS: [Slot, string][] = [
  ["username", "user\\s?name|user|login|kullan[ıi]c[ıi] ad[ıi]|اسم المستخدم"],
  ["address", "e-?mail address|e-?mail account|e-?mail|address|mailbox|e-?posta(?: adresi)?|البريد(?: الإلكتروني)?|الإيميل"],
  ["password", "password|pass|şifre|sifre|parola|كلمة (?:المرور|السر)|الباسورد"],
  ["imap", "imap port"],
  ["pop3", "pop3? port"],
  ["smtp", "smtp port"],
  ["incoming", "incoming(?: mail)? server|imap(?: server| host)?|pop3?(?: server| host)?|gelen(?: posta)? sunucu(?:su)?|(?:خادم|سيرفر) (?:البريد )?الوارد"],
  ["outgoing", "outgoing(?: mail)? server|smtp(?: server| host)?|giden(?: posta)? sunucu(?:su)?|(?:خادم|سيرفر) (?:البريد )?الصادر"],
];
const LABEL = new RegExp(`(?<=^|[\\s,;|•*-])(?:${LABELS.map(([slot, words]) => `(?<${slot}>${words})`).join("|")})\\*{0,2}\\s*[:：]\\*{0,2}`, "giu");
const EMAIL = /[^\s@<>"',;:()]+@[^\s@<>"',;:()]+\.[a-z]{2,}/i;

const port = (text: string | undefined) => {
  const n = Number(/\d{2,5}/.exec(text ?? "")?.[0]);
  return n > 0 && n < 65_536 ? n : null;
};
/** "mail.example.com:993 (SSL)" → the name and the number. */
const host = (text: string | undefined) => {
  const m = /([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::(\d{2,5}))?/i.exec(text ?? "");
  return { name: m?.[1]?.toLowerCase() ?? "", port: port(m?.[2]) };
};

/** What a message says about one login, for the form of an account. */
export function readLogin(text: string) {
  const found = [...text.matchAll(LABEL)];
  const of = (slot: Slot) => {
    const i = found.findIndex((m) => m.groups![slot] !== undefined);
    return i < 0 ? "" : text.slice(found[i]!.index + found[i]![0].length, found[i + 1]?.index).trim().split(/\r?\n/)[0]!.trim();
  };
  // "User: a, password: b" on one line.
  const username = (of("username") || EMAIL.exec(of("address") || text)?.[0] || "").replace(/[,;]$/, "");
  return { username, password: of("password"), loginUrl: /https?:\/\/[^\s<>"']+/i.exec(text)?.[0].replace(/[.,;)]+$/, "") };
}

/** Only the ones with an address. */
export const readMailboxes = (text: string): PastedMailbox[] => readBlocks(text).filter((b) => EMAIL.test(b.address));

/** One or several blocks such as "Username: … Password: … Incoming Server: … Outgoing Server: …", also when each is on one line. */
export function readBlocks(text: string): PastedMailbox[] {
  const found = [...text.matchAll(LABEL)].map((m) => ({ slot: LABELS.find(([slot]) => m.groups![slot] !== undefined)![0], label: m[0].toLowerCase(), from: m.index, to: m.index + m[0].length }));
  const blocks: Partial<Record<Slot, string>>[] = [];
  let now: Partial<Record<Slot, string>> = {};
  let type: IncomingType = "imap";
  const types: IncomingType[] = [];
  let repeated = false;
  const close = () => {
    repeated = false;
    if (Object.keys(now).length) {
      blocks.push(now);
      types.push(type);
    }
    now = {};
    type = "imap";
  };
  found.forEach((f, i) => {
    // A value ends with its line, or where the next label starts.
    const value = text.slice(f.to, found[i + 1]?.from).trim().split(/\r?\n/)[0]!.trim();
    const who = f.slot === "username" || f.slot === "address";
    // The same name and password again, now for the outgoing server.
    const again = who && now.password !== undefined && [now.username, now.address].some((x) => x !== undefined && x.toLowerCase() === value.toLowerCase());
    if (again) repeated = true;
    if (again || (f.slot === "password" && repeated && now.password !== undefined)) return;
    // The next one starts with a name again.
    if (now[f.slot] !== undefined ? f.slot !== "incoming" : who && now.password !== undefined && (now.username ?? now.address) !== undefined) close();
    if (f.slot === "incoming" && now.incoming !== undefined) return;
    if (f.slot === "incoming" && f.label.startsWith("pop")) type = "pop3";
    now[f.slot] = value;
  });
  close();
  return blocks.flatMap((b, i) => {
    const address = (EMAIL.exec(b.address ?? "") ?? EMAIL.exec(b.username ?? ""))?.[0].toLowerCase() ?? (b.address || b.username || "");
    // Without any name it isn't a mailbox. One with a wrong address is shown, so someone can correct it.
    if (!address || (!EMAIL.test(address) && !b.password)) return [];
    const [incoming, outgoing] = [host(b.incoming), host(b.outgoing)];
    const only = b.pop3 !== undefined && b.imap === undefined ? "pop3" : types[i]!;
    // cPanel writes this sentence where the password would be.
    const password = /^use the e-?mail account/i.test(b.password ?? "") ? "" : (b.password ?? "");
    return [{
      address, username: b.username || address, password,
      incomingType: only, incomingHost: incoming.name, incomingPort: incoming.port ?? port(only === "pop3" ? b.pop3 : b.imap),
      outgoingHost: outgoing.name, outgoingPort: outgoing.port ?? port(b.smtp),
    }];
  });
}
