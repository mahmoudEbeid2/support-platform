import type { Socket } from "node:net";
import { serve } from "./mail-servers";

/** A mailbox with real folders, for what moves and deletes messages. It understands only what we ask. */
export interface Mail { uid: number; date: string; from?: string; subject?: string; body?: string; size?: number; flags?: string[]; attachment?: boolean }
export interface BoxFolder { flags?: string; validity?: number; mail: Mail[]; /** Says no to these commands. */ refuse?: string[] }
export interface ImapBox {
  password: string;
  folders: Record<string, BoxFolder>;
  /** In KB. Used is counted when it isn't set. */
  limit?: number;
  capabilities?: string;
  separator?: string;
  /** Called before each command. True: the connection drops here. `after`: it is done first. */
  drop?: (command: string) => boolean | "after";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const raw = (m: Mail) => `From: ${m.from ?? "a@example.net"}\r\nSubject: ${m.subject ?? "x"}\r\n\r\n${m.body ?? "hello"}\r\n`;
const sizeOf = (m: Mail) => m.size ?? Buffer.byteLength(raw(m));
const quoted = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? `"${s.replace(/["\\]/g, "\\$&")}"` : `{${Buffer.byteLength(s)}}\r\n${s}`);
const inSet = (set: string, uid: number, last: number) => set.split(",").some((p) => {
  const [a, b = a] = p.split(":").map((x) => (x === "*" ? last : Number(x))) as [number, number?];
  return uid >= a && uid <= b!;
});

/** `at`: another address is another server. */
export function imapBox(o: ImapBox, at?: string) {
  const caps = o.capabilities ?? "IMAP4rev1 QUOTA UIDPLUS MOVE SPECIAL-USE";
  let nextUid = 90_000;
  return serve((line, s: Socket, state) => {
    const [tag, word = "", ...rest] = line.split(" ");
    const byUid = word.toUpperCase() === "UID";
    const command = (byUid ? rest.shift()! : word).toUpperCase();
    const args = rest.join(" ");
    const write = (text: string) => s.write(Buffer.from(text, "utf8"));
    const say = (...lines: string[]) => write(lines.map((l) => `${l}\r\n`).join(""));
    const drop = o.drop?.(command);
    if (drop === true) return void s.destroy();
    const ok = (...lines: string[]) => (drop === "after" ? void s.destroy() : void say(...lines, `${tag} OK done`));
    const folder = o.folders[state.box as string];
    if (folder?.refuse?.includes(command)) return say(`${tag} NO [OVERQUOTA] secret words of the server`);
    const sep = o.separator ?? "/";
    const picked = (set: string) => folder!.mail.filter((m, i) => inSet(set, byUid ? m.uid : i + 1, byUid ? 1e9 : folder!.mail.length));
    const gone = (list: Mail[]) => list.map((m) => {
      const i = folder!.mail.indexOf(m);
      folder!.mail.splice(i, 1);
      return `* ${i + 1} EXPUNGE`;
    });
    const put = (list: Mail[], to: string) => {
      const added = list.map((m) => ({ ...m, uid: nextUid++ }));
      o.folders[to]!.mail.push(...added);
      return `[COPYUID 1 ${list.map((m) => m.uid).join(",")} ${added.map((m) => m.uid).join(",")}]`;
    };
    switch (command) {
      case "CAPABILITY": return ok(`* CAPABILITY ${caps}`);
      case "LOGIN": return line.includes(o.password) ? say(`${tag} OK [CAPABILITY ${caps}] in`) : say(`${tag} NO [AUTHENTICATIONFAILED] no ${line}`);
      case "NAMESPACE": return ok(`* NAMESPACE (("" "${sep}")) NIL NIL`);
      case "LIST":
      case "LSUB":
        if (args.endsWith('"" ""')) return ok(`* LIST (\\Noselect) "${sep}" ""`);
        return ok(...Object.entries(o.folders).map(([name, f]) => `* ${command} (${f.flags ?? ""}) "${sep}" ${quoted(encode(name))}`));
      case "GETQUOTAROOT": {
        if (!o.limit) return say(`${tag} NO no quota`);
        const used = Object.values(o.folders).flatMap((f) => f.mail).reduce((n, m) => n + sizeOf(m), 0);
        return ok('* QUOTAROOT INBOX ""', `* QUOTA "" (STORAGE ${Math.ceil(used / 1024)} ${o.limit})`);
      }
      case "SELECT":
      case "EXAMINE": {
        const name = decode(/^"?(.*?)"?$/.exec(args.replace(/ \(.*\)$/, ""))![1]!);
        state.box = name;
        state.readOnly = command === "EXAMINE";
        const f = o.folders[name];
        return f ? say(`* ${f.mail.length} EXISTS`, "* 0 RECENT", `* OK [UIDVALIDITY ${f.validity ?? 1}] ok`, "* OK [UIDNEXT 99999] ok", "* FLAGS (\\Seen \\Deleted \\Flagged \\Draft)", "* OK [PERMANENTFLAGS (\\Seen \\Deleted \\Flagged \\Draft)] ok", `${tag} OK [READ-WRITE] done`) : say(`${tag} NO no such folder`);
      }
      case "STATUS": {
        const f = o.folders[decode(/^"?(.*?)"?$/.exec(args.replace(/ \(.*\)$/, ""))![1]!)];
        return f ? ok(`* STATUS "x" (UIDNEXT ${nextUid} UIDVALIDITY ${f.validity ?? 1})`) : say(`${tag} NO no such folder`);
      }
      case "SEARCH": {
        // The client decides about flags, dates and words again, so only some are understood here.
        const larger = /LARGER (\d+)/.exec(args)?.[1];
        const fits = folder!.mail.filter((m) => (!larger || sizeOf(m) > Number(larger)) && (!/(^| )DELETED/.test(args) || m.flags?.includes("\\Deleted")) && (!/UNFLAGGED/.test(args) || !m.flags?.includes("\\Flagged")));
        return ok(`* SEARCH ${fits.map((m) => m.uid).join(" ")}`.trimEnd());
      }
      case "FETCH": {
        const [set = "", ...what] = args.split(" ");
        const asked = what.join(" ").toUpperCase();
        for (const m of picked(set)) {
          const d = new Date(m.date);
          const parts = [`UID ${m.uid}`];
          if (asked.includes("FLAGS")) parts.push(`FLAGS (${(m.flags ?? []).join(" ")})`);
          if (asked.includes("RFC822.SIZE")) parts.push(`RFC822.SIZE ${sizeOf(m)}`);
          if (asked.includes("INTERNALDATE")) parts.push(`INTERNALDATE "${String(d.getUTCDate()).padStart(2, "0")}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} 10:00:00 +0000"`);
          const [user, host] = (m.from ?? "a@example.net").split("@");
          if (asked.includes("ENVELOPE")) parts.push(`ENVELOPE ("${d.toUTCString()}" ${quoted(m.subject ?? "x")} ${Array(3).fill(`((NIL NIL "${user}" "${host}"))`).join(" ")} NIL NIL NIL NIL "<${m.uid}@x>")`);
          if (asked.includes("BODYSTRUCTURE")) parts.push(m.attachment ? 'BODYSTRUCTURE (("TEXT" "PLAIN" NIL NIL NIL "7BIT" 5 1 NIL NIL NIL NIL)("APPLICATION" "PDF" ("NAME" "a.pdf") NIL NIL "BASE64" 9 NIL ("ATTACHMENT" ("FILENAME" "a.pdf")) NIL NIL) "MIXED" ("BOUNDARY" "x") NIL NIL NIL)' : 'BODYSTRUCTURE ("TEXT" "PLAIN" NIL NIL NIL "7BIT" 5 1 NIL NIL NIL NIL)');
          const body = /BODY(?:\.PEEK)?\[\](?:<(\d+)\.(\d+)>)?/.exec(asked);
          if (body) {
            const text = Buffer.from(raw(m), "utf8");
            const from = Number(body[1] ?? 0);
            const piece = body[2] ? text.subarray(from, from + Number(body[2])) : text;
            write(`* ${folder!.mail.indexOf(m) + 1} FETCH (${parts.join(" ")} BODY[]${body[1] ? `<${from}>` : ""} {${piece.length}}\r\n`);
            s.write(piece);
            write(")\r\n");
          } else say(`* ${folder!.mail.indexOf(m) + 1} FETCH (${parts.join(" ")})`);
        }
        return ok();
      }
      case "STORE": {
        for (const m of picked(args.split(" ")[0]!)) m.flags = [...new Set([...(m.flags ?? []), ...(/\(([^)]*)\)/.exec(args)?.[1]?.split(" ") ?? [])])];
        return ok();
      }
      case "MOVE":
      case "COPY": {
        const [set = "", ...to] = args.split(" ");
        const list = picked(set);
        const code = put(list, decode(to.join(" ").replaceAll('"', "")));
        const lines = command === "MOVE" ? gone(list) : [];
        return drop === "after" ? void s.destroy() : say(...(command === "MOVE" ? [`* OK ${code} moved`] : []), ...lines, `${tag} OK ${command === "COPY" ? code : ""} done`);
      }
      // Without a list of messages: everything that is marked.
      case "EXPUNGE": return ok(...gone((byUid ? picked(args) : [...folder!.mail]).filter((m) => m.flags?.includes("\\Deleted"))));
      case "LOGOUT": return void s.end(`* BYE bye\r\n${tag} OK done\r\n`);
      default: return ok();
    }
  }, `* OK [CAPABILITY ${caps}] ready`, at);
}

/** Modified UTF-7, for the names of folders. */
const encode = (s: string) => s.replace(/&/g, "&-").replace(/[^\x20-\x7e]+/g, (t) => `&${Buffer.from(t, "utf16le").swap16().toString("base64").replace(/=+$/, "").replace(/\//g, ",")}-`);
const decode = (s: string) => s.replace(/&([^-]*)-/g, (_, b: string) => (b ? Buffer.from(b.replace(/,/g, "/"), "base64").swap16().toString("utf16le") : "&"));
