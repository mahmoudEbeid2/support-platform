import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { Fetcher } from "@/core/http/safe-fetch";
import type { Place } from "./words";

/** Looks at an address from several countries. Null when it can't: that never stops our own check. */
export interface ReachProvider {
  name: string;
  check(url: string, o: { get: Fetcher; signal: AbortSignal; waitMs?: number }): Promise<Place[] | null>;
}

const NODES = 10;
const WAIT_MS = 1_500;
/** Most answer in 3 seconds. A slow site can take longer. */
const TRIES = 9;

const asked = z.object({ ok: z.literal(1), request_id: z.string().regex(/^[\w-]{1,64}$/), nodes: z.record(z.string(), z.array(z.string().nullable())) });
const answers = z.record(z.string(), z.unknown());
/** `[[1, 0.13, "OK", "200", "1.2.3.4"]]`: worked, seconds, text, status, address. */
const one = z.tuple([z.tuple([z.number(), z.number().nullable(), z.string().nullish(), z.union([z.string(), z.number()]).nullish(), z.string().nullish()]).rest(z.unknown())]).rest(z.unknown());

function place(name: string, raw: unknown): Place {
  const unknown: Place = { name, state: "unknown", ms: null, ip: null, note: "No answer from this place" };
  const parsed = one.safeParse(raw);
  if (!parsed.success) return unknown;
  const [ok, seconds, text, status, ip] = parsed.data[0];
  const code = Number(status) || 0;
  const seen = { name, ms: seconds === null ? null : Math.round(seconds * 1000), ip: ip ?? null };
  // The server is there, it only doesn't like robots.
  if (ok !== 1 && [401, 403, 429].includes(code)) return { ...seen, state: "up", note: `Answers, but refuses robots (HTTP ${code})` };
  return { ...seen, state: ok === 1 ? "up" : "down", note: code ? `HTTP ${code}` : (text ?? "").slice(0, 120) || "Didn't answer" };
}

/** https://check-host.net/about/api */
export const checkHost: ReachProvider = {
  name: "check-host.net",
  async check(url, { get, signal, waitMs = WAIT_MS }) {
    const json = async (path: string) => {
      const res = await get(`https://check-host.net/${path}`, { headers: { accept: "application/json" }, timeoutMs: 8_000, maxBytes: 200_000, signal });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      return JSON.parse(res.body) as unknown;
    };
    try {
      const { request_id, nodes } = asked.parse(await json(`check-http?host=${encodeURIComponent(url)}&max_nodes=${NODES}`));
      const keys = Object.keys(nodes);
      if (!keys.length) return null;
      let seen: Record<string, unknown> = {};
      for (let i = 0; i < TRIES; i++) {
        await sleep(waitMs, undefined, { signal });
        // One bad answer in the middle isn't the end.
        seen = answers.catch(seen).parse(await json(`check-result/${request_id}`).catch(() => { signal.throwIfAborted(); return seen; }));
        if (keys.every((k) => seen[k])) break;
      }
      const places = keys.map((k) => place([nodes[k]![1], nodes[k]![2]].filter(Boolean).join(", ") || k, seen[k]));
      return places.some((p) => p.state !== "unknown") ? places.sort((a, b) => a.name.localeCompare(b.name)) : null;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  },
};
