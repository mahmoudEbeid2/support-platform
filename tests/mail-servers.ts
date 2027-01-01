import { createServer, type AddressInfo, type Server, type Socket } from "node:net";

/** Small mail servers for the tests. They know one login, and write down what they were sent. */
export interface MailServer { port: number; seen: string[]; close(): Promise<void> }

export async function serve(onLine: (line: string, socket: Socket, state: Record<string, unknown>) => void, hello: string | null, at = "127.0.0.1"): Promise<MailServer> {
  const sockets = new Set<Socket>();
  const seen: string[] = [];
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    let rest = "";
    const state = {};
    socket.on("error", () => undefined).on("close", () => sockets.delete(socket));
    if (hello !== null) socket.write(`${hello}\r\n`);
    socket.on("data", (d) => {
      rest += d.toString("latin1");
      for (let i; (i = rest.indexOf("\r\n")) >= 0; ) {
        const line = rest.slice(0, i);
        rest = rest.slice(i + 2);
        seen.push(line);
        if (hello !== null) onLine(line, socket, state);
      }
    });
  });
  await new Promise<void>((ok) => server.listen(0, at, ok));
  return { port: (server.address() as AddressInfo).port, seen, close: () => new Promise((ok) => { for (const s of sockets) s.destroy(); server.close(() => ok()); }) };
}

export interface Folder { [name: string]: { uid: number; headers: string }[] }

/** `quota`: used and limit in KB. */
export const imapServer = (o: { password: string; quota?: [number, number]; folders?: () => Folder; refuse?: string }) =>
  serve((line, s, state) => {
    const [tag, word = "", ...args] = line.split(" ");
    const command = word.toUpperCase() === "UID" ? `UID ${args.shift()!.toUpperCase()}` : word.toUpperCase();
    const say = (...lines: string[]) => s.write(lines.map((l) => `${l}\r\n`).join(""));
    const folder = () => o.folders?.()[state.box as string];
    if (command === "CAPABILITY") return say("* CAPABILITY IMAP4rev1 QUOTA UIDPLUS", `${tag} OK done`);
    if (command === "LOGIN") return line.includes(`"${o.password}"`) || line.endsWith(` ${o.password}`) ? say(`${tag} OK [CAPABILITY IMAP4rev1 QUOTA UIDPLUS] Logged in`) : say(o.refuse ? `${tag} NO ${o.refuse}` : `${tag} NO [AUTHENTICATIONFAILED] Authentication failed: ${line}`);
    if (command === "NAMESPACE") return say('* NAMESPACE (("" "/")) NIL NIL', `${tag} OK done`);
    // How a client asks for the separator.
    if (command === "LIST" && line.endsWith('"" ""')) return say('* LIST (\\Noselect) "/" ""', `${tag} OK done`);
    if (command === "LIST" || command === "LSUB") return say(...Object.keys(o.folders?.() ?? { INBOX: [] }).map((f) => `* ${command} () "/" "${f}"`), `${tag} OK done`);
    if (command === "GETQUOTAROOT") return o.quota ? say('* QUOTAROOT INBOX ""', `* QUOTA "" (STORAGE ${o.quota[0]} ${o.quota[1]})`, `${tag} OK done`) : say(`${tag} NO no quota`);
    if (command === "SELECT" || command === "EXAMINE") {
      state.box = args.join(" ").replaceAll('"', "");
      const f = folder();
      return f ? say(`* ${f.length} EXISTS`, "* 0 RECENT", "* OK [UIDVALIDITY 1] ok", "* OK [UIDNEXT 99] ok", "* FLAGS (\\Seen \\Deleted)", "* OK [PERMANENTFLAGS (\\Seen \\Deleted)] ok", `${tag} OK [READ-WRITE] done`) : say(`${tag} NO [NONEXISTENT] no such folder`);
    }
    if (command === "UID SEARCH" || command === "SEARCH") {
      const f = folder()!;
      return say(`* SEARCH ${f.flatMap((m, i) => (/HEADER|SUBJECT/i.test(line) && !m.headers.includes(/"?(\w{12,})"?$/.exec(line)?.[1] ?? "?") ? [] : [command === "SEARCH" ? i + 1 : m.uid])).join(" ")}`.trimEnd(), `${tag} OK done`);
    }
    if (command === "UID FETCH" || command === "FETCH") {
      const f = folder()!;
      const n = Number(args[0]!.split(":")[0]);
      const i = f.findIndex((m, x) => (command === "FETCH" ? x + 1 : m.uid) === n);
      const what = /BODY\.PEEK(\[[^\]]*\])/i.exec(line)?.[1] ?? "[HEADER]";
      if (i >= 0) s.write(`* ${i + 1} FETCH (UID ${f[i]!.uid} BODY${what} {${Buffer.byteLength(f[i]!.headers)}}\r\n${f[i]!.headers})\r\n`);
      return say(`${tag} OK done`);
    }
    if (command === "UID STORE" || command === "STORE") return say(`${tag} OK done`);
    if (command === "UID EXPUNGE" || command === "EXPUNGE") {
      const f = folder()!;
      const gone = args[0] ? f.findIndex((m) => m.uid === Number(args[0])) : 0;
      if (gone >= 0) f.splice(gone, 1);
      return say(`* ${gone + 1} EXPUNGE`, `${tag} OK done`);
    }
    if (command === "LOGOUT") return void s.end(`* BYE bye\r\n${tag} OK done\r\n`);
    say(`${tag} OK done`);
  }, "* OK [CAPABILITY IMAP4rev1 QUOTA UIDPLUS] ready");

export const popServer = (password: string) =>
  serve((line, s) => {
    if (line.startsWith("PASS ")) s.write(line === `PASS ${password}` ? "+OK in\r\n" : `-ERR [AUTH] wrong ${line}\r\n`);
    else s.write("+OK\r\n");
  }, "+OK ready");

export const smtpServer = (password: string, o: { onMail?: (mail: string) => void } = {}) =>
  serve((line, s, state) => {
    if (state.data) {
      if (line !== ".") return void (state.mail = `${state.mail ?? ""}${line}\r\n`);
      state.data = false;
      o.onMail?.(state.mail as string);
      return void s.write("250 queued\r\n");
    }
    if (line.startsWith("EHLO")) return void s.write("250-test\r\n250 AUTH PLAIN\r\n");
    if (line.startsWith("AUTH PLAIN")) return void s.write(Buffer.from(line.slice(11), "base64").toString().split("\0")[2] === password ? "235 ok\r\n" : `535 5.7.8 no: ${line}\r\n`);
    if (line === "STARTTLS") return void s.write("502 not here\r\n");
    if (line === "DATA") {
      state.data = true;
      return void s.write("354 go\r\n");
    }
    if (line === "QUIT") return void s.end("221 bye\r\n");
    s.write("250 ok\r\n");
  }, "220 test ESMTP");

/** Takes the connection and never says anything. */
export const silentServer = () => serve(() => undefined, null);
