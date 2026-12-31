import { connect as connectPlain, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";
import type { Security } from "../constants";

const MAX_LINE = 4_096;

/** Logs in and out again, and reads nothing. Throws what went wrong, never with what was sent. */
export async function pop3Login(o: { ip: string; servername?: string; port: number; security: Security; user: string; pass: string; timeoutMs: number; signal: AbortSignal }) {
  // A line break would be a command of its own.
  if (/[\r\n]/.test(o.user + o.pass)) throw Object.assign(new Error("Login refused"), { code: "POP3_AUTH" });
  let socket: Socket;
  let waiting: { ok(line: string): void; no(err: Error): void } | null = null;
  let buffer = "";
  let broken: Error | null = null;
  const fail = (err: Error) => {
    broken ??= err;
    waiting?.no(broken);
    waiting = null;
  };
  const feed = (chunk: Buffer) => {
    buffer += chunk.toString("latin1");
    const end = buffer.indexOf("\n");
    if (end < 0) return buffer.length > MAX_LINE ? fail(new Error("Answer too long")) : undefined;
    if (!waiting) return;
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    waiting.ok(line);
    waiting = null;
  };
  const listen = (s: Socket) => {
    s.setTimeout(o.timeoutMs, () => fail(Object.assign(new Error("Timeout"), { code: "ETIMEDOUT" })));
    s.on("error", fail).on("close", () => fail(Object.assign(new Error("Connection closed"), { code: "ECONNRESET" }))).on("data", feed);
    return s;
  };
  const ask = async (command: string | null, code?: string) => {
    if (broken) throw broken;
    const answer = new Promise<string>((ok, no) => (waiting = { ok, no }));
    if (command !== null) socket.write(`${command}\r\n`);
    else feed(Buffer.alloc(0));
    const line = await answer;
    if (/^\+OK\b/i.test(line)) return;
    throw Object.assign(new Error(/\[(IN-USE|SYS\/TEMP|LOGIN-DELAY)\]/i.test(line) ? "try again later" : "The server said no"), { code });
  };
  const tls = { host: o.ip, port: o.port, ...(o.servername && { servername: o.servername }) };
  socket = listen(o.security === "ssl" ? connectTls(tls) : connectPlain({ host: o.ip, port: o.port }));
  const stop = () => fail(Object.assign(new Error("aborted"), { code: "ETIMEDOUT" }));
  o.signal.addEventListener("abort", stop, { once: true });
  try {
    await ask(null);
    if (o.security === "starttls") {
      await ask("STLS", "ETLS");
      const plain = socket;
      plain.removeAllListeners("data").removeAllListeners("close").setTimeout(0);
      // What came before the secure connection could be from anyone.
      buffer = "";
      socket = listen(connectTls({ socket: plain, ...(o.servername ? { servername: o.servername } : { host: o.ip }) }));
      await new Promise<void>((ok, no) => {
        socket.once("secureConnect", ok);
        waiting = { ok: () => undefined, no };
      });
      waiting = null;
    }
    await ask(`USER ${o.user}`, "POP3_AUTH");
    await ask(`PASS ${o.pass}`, "POP3_AUTH");
    socket.write("QUIT\r\n");
  } finally {
    o.signal.removeEventListener("abort", stop);
    socket.destroy();
  }
}
