import { Client } from "pg";
import { LIVE_CHANNEL, type Signal } from "./signal";

/** One database connection listens for everyone who has the app open. */

/** `resync`: some signals may be lost, so look again. `bye`: this server stops. `online`: someone came or left. */
export type Heard = Signal | { t: "resync" } | { t: "bye" } | { t: "online"; w: string };
type Listener = (s: Heard) => void;

interface Hub {
  listeners: Set<Listener>;
  client: Client | null;
  starting: boolean;
  /** By workspace, then by person: how many tabs. */
  online: Map<string, Map<string, { name: string; tabs: number }>>;
}
// Next.js can load this file more than once in one process.
const g = globalThis as unknown as { __hub?: Hub };
// An open page would keep the old server waiting. It connects to the new one by itself.
if (!g.__hub) process.once("SIGTERM", () => tell({ t: "bye" }));
const hub = (g.__hub ??= { listeners: new Set(), client: null, starting: false, online: new Map() });

const tell = (s: Heard) => {
  for (const l of [...hub.listeners]) l(s);
};

const CHECK_SECONDS = 30;

async function start(wait = 1000) {
  if (hub.client || hub.starting) return;
  hub.starting = true;
  const client = new Client({ connectionString: process.env.DATABASE_URL, keepAlive: true, connectionTimeoutMillis: 10_000, query_timeout: 10_000 });
  const check: { timer?: NodeJS.Timeout } = {};
  let over = false;
  const lost = (err?: Error) => {
    if (over) return;
    over = true;
    clearInterval(check.timer);
    hub.client = null;
    hub.starting = false;
    client.end().catch(() => undefined);
    if (err) console.error("[live] listening stopped:", err.message);
    if (hub.listeners.size) setTimeout(() => void start(Math.min(wait * 2, 30_000)), wait).unref();
  };
  client.on("error", lost);
  client.on("end", () => lost());
  client.on("notification", (n) => {
    try {
      tell(JSON.parse(n.payload ?? "") as Signal);
    } catch { /* Not one of ours. */ }
  });
  try {
    await client.connect();
    await client.query(`listen ${LIVE_CHANNEL}`);
  } catch (err) {
    return lost(err as Error);
  }
  if (over) return;
  hub.client = client;
  hub.starting = false;
  // A connection can die without a word.
  check.timer = setInterval(() => void client.query("select 1").then(() => (wait = 1000), lost), CHECK_SECONDS * 1000);
  check.timer.unref();
  tell({ t: "resync" });
}

export function listen(l: Listener) {
  hub.listeners.add(l);
  void start();
  return () => void hub.listeners.delete(l);
}

/** For tests: resolves when signals arrive. */
export async function listening() {
  while (!hub.client) await new Promise((r) => setTimeout(r, 20));
}
export async function stopListening() {
  hub.listeners.clear();
  await hub.client?.end();
}

/* ---------- Who is here ---------- */

/** Loading a new page is not leaving. */
const GONE_AFTER = 5000;

export function arrive(w: string, person: { id: string; name: string }) {
  const here = hub.online.get(w) ?? new Map<string, { name: string; tabs: number }>();
  hub.online.set(w, here);
  const known = here.get(person.id);
  here.set(person.id, { name: person.name, tabs: (known?.tabs ?? 0) + 1 });
  if (!known) tell({ t: "online", w });
  let left = false;
  return () => {
    if (left) return;
    left = true;
    setTimeout(() => {
      const p = here.get(person.id);
      if (!p || --p.tabs > 0) return;
      here.delete(person.id);
      tell({ t: "online", w });
    }, GONE_AFTER).unref();
  };
}

export const whoIsOnline = (w: string) => [...(hub.online.get(w) ?? [])].map(([id, p]) => ({ id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name));
