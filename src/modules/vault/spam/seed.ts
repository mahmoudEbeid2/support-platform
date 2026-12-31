import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { ImapFlow } from "imapflow";
import type { SeedInbox } from "@/core/settings/sending";
import { imapClient, publicAddress, smtpTransport, WAIT_MS, within, type Resolve } from "../login/connect";
import { explainLogin } from "../login/explain";
import type { MailSettings } from "../login/words";
import { readHeaders } from "./headers";
import type { SpamTest } from "./words";

export interface SeedDeps { resolve?: Resolve; waitMs?: number; pollMs?: number; totalMs?: number }

const seedServer = (s: SeedInbox) => ({ host: s.host, port: s.port, security: s.port === 143 ? ("starttls" as const) : ("ssl" as const) });

async function openSeed(s: SeedInbox, server: ReturnType<typeof seedServer> | Parameters<typeof imapClient>[0], { resolve = publicAddress, waitMs = WAIT_MS }: SeedDeps) {
  const client = imapClient(server, await within(waitMs, resolve(s.host), () => undefined), { user: s.username || s.address, pass: s.password }, waitMs);
  await within(waitMs * 2, client.connect(), () => client.authenticated || client.close());
  return client;
}

/** Whether we can get in, and both folders are there. Null: all fine. */
export async function checkSeed(s: SeedInbox, deps: SeedDeps & { security?: "none" } = {}): Promise<string | null> {
  const server = { ...seedServer(s), ...(deps.security && { security: deps.security }) };
  let client: ImapFlow;
  try {
    client = await openSeed(s, server, deps);
  } catch (err) {
    return explainLogin(err, { protocol: "imap", ...server, username: s.username || s.address }).hint ?? "The login doesn't work.";
  }
  try {
    const names = (await client.list()).map((f) => f.path);
    const missing: string[] = [];
    // Opened, not compared: some servers put a prefix in front of the names.
    for (const f of [s.inbox, s.spam]) await client.mailboxOpen(f, { readOnly: true }).catch(() => missing.push(f));
    return missing.length ? `There is no folder called ${missing.join(" or ")}. There are: ${names.slice(0, 15).join(", ")}.` : null;
  } catch {
    return "The login works, but the folders can't be read.";
  } finally {
    client.close();
  }
}

/** Looks for the email in one folder, reads its headers and takes it away. */
async function find(client: ImapFlow, folder: string, token: string, remove: boolean): Promise<string | null> {
  await client.mailboxOpen(folder);
  const uids = await client.search({ header: { subject: token } }, { uid: true });
  if (!Array.isArray(uids) || !uids.length) return null;
  const message = await client.fetchOne(String(uids[0]), { headers: true }, { uid: true });
  const raw = message && message.headers ? message.headers.toString("latin1") : "";
  // It landed, also when it can't be taken away.
  if (remove) await takeAway(client, uids).catch(() => undefined);
  return raw;
}

/** In Gmail, deleting from a folder only takes the label off. From the trash it is really gone. */
async function takeAway(client: ImapFlow, uids: number[]) {
  const range = uids.join(",");
  const trash = client.capabilities.has("X-GM-EXT-1") ? (await client.list()).find((f) => f.specialUse === "\\Trash")?.path : undefined;
  if (!trash) return void (await client.messageDelete(range, { uid: true }));
  const moved = await client.messageMove(range, trash, { uid: true });
  const there = moved && moved.uidMap ? [...moved.uidMap.values()] : [];
  if (!there.length) return;
  await client.mailboxOpen(trash);
  await client.messageDelete(there.join(","), { uid: true });
}

/**
 * Sends one short email from the mailbox to our own inbox, and looks where it lands.
 * Our inbox is opened first: when that doesn't work, nothing is sent.
 */
export async function sendAndLook(box: MailSettings, password: string, seed: SeedInbox, deps: SeedDeps & { security?: "none" } = {}): Promise<SpamTest> {
  const { resolve = publicAddress, waitMs = WAIT_MS, pollMs = 5_000, totalMs = 120_000 } = deps;
  const server = { ...seedServer(seed), ...(deps.security && { security: deps.security }) };
  const auth = { user: box.username || box.address, pass: password };
  const token = randomBytes(8).toString("hex");
  const broken = (err: unknown): SpamTest => ({ folder: null, error: { where: "seed", part: explainLogin(err, { protocol: "imap", ...server, username: seed.username || seed.address }) } });

  let client: ImapFlow;
  try {
    client = await openSeed(seed, server, deps);
  } catch (err) {
    return broken(err);
  }
  try {
    const outgoing = { host: box.outgoingHost, port: box.outgoingPort, security: box.outgoingSecurity };
    try {
      const transport = smtpTransport(outgoing, await within(waitMs, resolve(outgoing.host), () => undefined), auth, waitMs);
      await within(waitMs * 3, transport.sendMail({
        from: box.address, to: seed.address, subject: `Checking our email, reference ${token}`,
        text: "Hello,\n\nThis is a short message to check that our emails arrive in the inbox. There is nothing to do, and no need to answer.\n\nBest regards",
      }), () => transport.close());
    } catch (err) {
      return { folder: null, error: { where: "mailbox", part: explainLogin(err, { protocol: "smtp", ...outgoing, username: auth.user }) } };
    }
    const until = Date.now() + totalMs;
    for (;;) {
      for (const [folder, name] of [["inbox", seed.inbox], ["spam", seed.spam]] as const) {
        const raw = await within(waitMs * 2, find(client, name, token, true), () => undefined);
        if (raw !== null) return { folder, ...readHeaders(raw) };
      }
      if (Date.now() + pollMs > until) return { folder: "missing" };
      await sleep(pollMs);
    }
  } catch (err) {
    return broken(err);
  } finally {
    client.close();
  }
}
