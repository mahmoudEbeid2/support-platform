import { csvRows } from "@/core/csv";
import type { IncomingType } from "../constants";
import { readBlocks, type PastedMailbox } from "../paste";

/** Runs in the browser only, like `paste.ts`: neither the text nor the file is ever sent. */

export const MAX_ROWS = 1000;
export const MAX_BYTES = 2 * 1024 * 1024;

export interface FoundMailbox extends PastedMailbox {
  webmail: string;
  notes: string;
  /** What the list says about the site: "example.com". */
  site: string;
}
export const COLUMNS = ["address", "password", "username", "incomingHost", "incomingPort", "outgoingHost", "outgoingPort", "webmail", "site", "notes"] as const;
export type Column = (typeof COLUMNS)[number];
export const COLUMN_LABELS: Record<Column, string> = {
  address: "Email", password: "Password", username: "Username", incomingHost: "Incoming server", incomingPort: "Incoming port",
  outgoingHost: "Outgoing server", outgoingPort: "Outgoing port", webmail: "Webmail", site: "Site", notes: "Notes",
};
/** Null: this column isn't used. */
export type Mapping = (Column | null)[];
export interface Sheet { rows: string[][]; /** The first row says what the columns are. */ header: boolean; mapping: Mapping }

/** `sheet`: a table where someone has to say what the columns are. */
export type Read = { mailboxes: FoundMailbox[] } | { sheet: Sheet };

const EMAIL = /[^\s@<>"',;:()|]+@[^\s@<>"',;:()|]+\.[a-z]{2,}/i;
const HOST = /^((?:[a-z0-9-]+\.)+[a-z]{2,})(?::(\d{2,5}))?$/i;
const none = { username: "", password: "", incomingType: "imap" as IncomingType, incomingHost: "", incomingPort: null, outgoingHost: "", outgoingPort: null, webmail: "", notes: "", site: "" };

/* ---------- Tables ---------- */

/** "E-Posta Adresi" and "e_posta adresi" are the same, and so is "الإيميل" without its hamza. */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ı", "i").replace(/[^\p{L}\p{N}]/gu, "");
const NAMES: Record<Column, string> = {
  address: "email|mail|emailaddress|mailaddress|emailaccount|mailbox|address|account|eposta|epostaadresi|mailadresi|البريد|البريد الإلكتروني|الإيميل|إيميل|الحساب",
  password: "password|pass|pw|pwd|passwd|şifre|parola|الباسورد|باسورد|كلمة المرور|كلمة السر",
  username: "username|user|login|kullanıcı|kullanıcı adı|اسم المستخدم|المستخدم",
  incomingHost: "incoming|incoming server|incoming mail server|incoming host|imap|imap server|imap host|pop|pop3|pop3 server|pop3 host|server|mail server|host|gelen|gelen sunucu|gelen posta sunucusu|sunucu|سيرفر الوارد|خادم الوارد|السيرفر|الوارد",
  incomingPort: "incoming port|imap port|pop port|pop3 port|gelen port|بورت الوارد",
  outgoingHost: "outgoing|outgoing server|outgoing mail server|outgoing host|smtp|smtp server|smtp host|giden|giden sunucu|giden posta sunucusu|سيرفر الصادر|خادم الصادر|الصادر",
  outgoingPort: "outgoing port|smtp port|giden port|بورت الصادر",
  webmail: "webmail|webmail url|webmail link|web mail|ويب ميل",
  site: "site|website|web site|domain|site domain|alan adı|الموقع|الدومين",
  notes: "notes|note|comment|comments|not|notlar|açıklama|ملاحظات|ملاحظة",
};
const BY_NAME = new Map(COLUMNS.flatMap((c) => NAMES[c].split("|").map((n) => [plain(n), c] as const)));

/** What the words of a first row mean. Every column is used once. */
export function mapHeader(cells: string[]): Mapping {
  const used = new Set<Column>();
  return cells.map((cell) => {
    const column = BY_NAME.get(plain(cell)) ?? null;
    if (!column || used.has(column)) return null;
    used.add(column);
    return column;
  });
}

/** "Email" and "Password" are both there. A list where the username is the address is fine too. */
export const isMapped = (m: Mapping) => m.includes("password") && (m.includes("address") || m.includes("username"));

/** A start for someone who has to say it: the column with the addresses, and nothing else we can't be sure of. */
function guess(rows: string[][]): Sheet {
  const width = Math.max(...rows.map((r) => r.length));
  const header = !rows[0]!.some((c) => EMAIL.test(c));
  const mapping: Mapping = header ? mapHeader(rows[0]!) : [];
  while (mapping.length < width) mapping.push(null);
  const body = rows.slice(header ? 1 : 0, 50);
  if (!mapping.includes("address")) {
    const at = mapping.findIndex((c, i) => c === null && body.filter((r) => EMAIL.test(r[i] ?? "")).length > body.length / 2);
    if (at >= 0) mapping[at] = "address";
  }
  return { rows, header, mapping };
}

const portOf = (text: string) => {
  const n = Number(/\d{2,5}/.exec(text.replace(/[.,](?=\d{3}\b)/g, ""))?.[0]);
  return n > 0 && n < 65_536 ? n : null;
};
const hostOf = (text: string) => {
  const m = HOST.exec(text.trim().replace(/^[a-z0-9]+:\/\//i, "").replace(/\/.*$/, ""));
  return { name: m?.[1]!.toLowerCase() ?? text.trim().toLowerCase(), port: m?.[2] ? Number(m[2]) : null };
};

export function fromSheet({ rows, header, mapping }: Sheet): FoundMailbox[] {
  const pop = header && /^pop/.test(plain(rows[0]![mapping.indexOf("incomingHost")] ?? ""));
  return rows.slice(header ? 1 : 0).flatMap((cells) => {
    const of = (c: Column) => (mapping.includes(c) ? (cells[mapping.indexOf(c)] ?? "").trim() : "");
    const typed = of("address") || of("username");
    // A title, or a line with a total.
    if (!typed && !of("password")) return [];
    const [incoming, outgoing] = [hostOf(of("incomingHost")), hostOf(of("outgoingHost"))];
    const address = (EMAIL.exec(typed)?.[0] ?? typed).toLowerCase();
    return [{
      ...none, address, username: of("username") || address, password: of("password"), incomingType: pop ? "pop3" : "imap",
      incomingHost: incoming.name, incomingPort: portOf(of("incomingPort")) ?? incoming.port, outgoingHost: outgoing.name, outgoingPort: portOf(of("outgoingPort")) ?? outgoing.port,
      webmail: of("webmail"), notes: of("notes"), site: of("site"),
    }];
  });
}

/** A sheet of a workbook, or a text in columns. */
export function readRows(rows: string[][]): Read | null {
  if (!rows.length) return null;
  const mapping = mapHeader(rows[0]!);
  if (isMapped(mapping) && !rows[0]!.some((c) => EMAIL.test(c))) return { mailboxes: fromSheet({ rows, header: true, mapping }) };
  // Someone wrote "Username:" in one cell and the name in the next one.
  const blocks = readBlocks(rows.map((r) => r.join(" ")).join("\n"));
  if (blocks.length) return { mailboxes: blocks.map((b) => ({ ...none, ...b })) };
  return rows.some((r) => r.length > 1) && rows.some((r) => r.some((c) => EMAIL.test(c))) ? { sheet: guess(rows) } : null;
}

/* ---------- One on each line ---------- */

/** The address, what is between, and the rest. */
const LINE = new RegExp(`^[\\s"'•*\\-–]*(?:\\d+[.)]\\s+)?(${EMAIL.source})["']?(\\s*[|;,:\\t]\\s*|\\s+[-–—/]\\s+|\\s+)(.+)$`, "i");

const escaped = (text: string) => text.replace(/[|\\^$.*+?()[\]{}]/g, "\\$&");
/** Servers at the end belong to the mailbox. What is before them is the password, as it was written. */
function splitHosts(rest: string, sep: string, domain: string) {
  const tail = new RegExp(`^(.*\\S)${sep === "" ? "\\s+" : `\\s*${escaped(sep)}\\s*`}((?:[a-z0-9-]+\\.)+[a-z]{2,})(?::(\\d{2,5}))?$`, "i");
  const hosts: { name: string; port: number | null }[] = [];
  for (let m = tail.exec(rest); m && hosts.length < 2; m = tail.exec(rest)) {
    // "my.secret" can be a password. A server starts like one, or is on the domain.
    if (!/^(mail|imap|smtp|pop3?|webmail|mx|outlook|server)\d*[.-]/i.test(m[2]!) && !m[2]!.toLowerCase().endsWith(domain)) break;
    hosts.unshift({ name: m[2]!.toLowerCase(), port: m[3] ? Number(m[3]) : null });
    rest = m[1]!;
  }
  return { rest, hosts };
}

function readLines(lines: string[]): Read | null {
  const found: FoundMailbox[] = [];
  const widths = new Set<number>();
  let sep = "";
  for (const line of lines) {
    const m = LINE.exec(line);
    if (!m) {
      // Only an address: it is in the list, and says that the password is missing.
      const alone = new RegExp(`^\\W*(${EMAIL.source})[\\s"',;|:]*$`, "i").exec(line)?.[1]?.toLowerCase();
      if (alone) found.push({ ...none, address: alone, username: alone });
      continue;
    }
    const [address, between, rest] = [m[1]!.toLowerCase(), m[2]!.trim(), m[3]!.trim()];
    const tab = m[2]!.includes("\t") ? "\t" : between;
    const { rest: left, hosts } = splitHosts(rest, tab, address.split("@")[1]!);
    const inColumns = [",", ";", "\t", "|"].includes(tab);
    // "a@x.com,"p,1"": the quotes are of the file.
    const cells = inColumns ? csvRows(left, tab)[0]! : [left];
    const quoted = inColumns && left.startsWith('"') && cells.length === 1;
    sep ||= tab;
    widths.add(inColumns && tab === sep ? cells.length : 0);
    const password = quoted ? cells[0]! : left;
    const [incoming, outgoing = incoming] = hosts;
    found.push({ ...none, address, username: address, password, ...(incoming && { incomingHost: incoming.name, incomingPort: incoming.port }), ...(outgoing && { outgoingHost: outgoing.name, outgoingPort: hosts[1]?.port ?? null }) });
  }
  if (!found.length) return null;
  // More columns than we know, on every line: that isn't a password with a comma.
  const [width] = widths;
  if (found.length > 1 && widths.size === 1 && width! > 1) return { sheet: guess(csvRows(lines.join("\n"), sep)) };
  return { mailboxes: found };
}

/* ---------- Any text ---------- */

export function readText(input: string): Read | null {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\u00A0/g, " ");
  const lines = text.split("\n").filter((l) => l.trim());
  const [first] = lines;
  if (!first) return null;
  // Columns with names. "Email: Password:" is a block, so the colon only counts between two known words.
  for (const sep of ["\t", ";", ",", "|", ":"]) {
    if (first.includes(sep) && !EMAIL.test(first) && isMapped(mapHeader(first.split(sep).map((c) => c.replace(/^\s*"|"\s*$/g, ""))))) return { mailboxes: fromSheet({ rows: csvRows(text, sep), header: true, mapping: mapHeader(csvRows(text, sep)[0]!) }) };
  }
  const blocks = readBlocks(text);
  if (blocks.length) return { mailboxes: blocks.map((b) => ({ ...none, ...b })) };
  const listed = readLines(lines);
  if (listed) return listed;
  const sep = ["\t", ";", ",", "|"].find((s) => lines.filter((l) => l.includes(s)).length > lines.length / 2);
  return sep ? readRows(csvRows(text, sep)) : null;
}
