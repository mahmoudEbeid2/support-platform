import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { ReachProvider } from "./external";
import type { Place } from "./words";

const API = "https://api.globalping.io/v1/measurements";
/** Where our clients and their visitors are. */
export const COUNTRIES: Record<string, string> = { EG: "Egypt", TR: "Turkey", MY: "Malaysia", DE: "Germany", GB: "UK", US: "USA", AE: "UAE", SG: "Singapore" };
const WAIT_MS = 1_000;
const TRIES = 15;

const asked = z.object({ id: z.string().regex(/^[\w-]{1,64}$/) });
const answer = z.object({
  status: z.string(),
  results: z.array(z.object({
    probe: z.object({ country: z.string(), city: z.string().nullish() }),
    result: z.object({
      status: z.string(), resolvedAddress: z.string().nullish(), statusCode: z.number().nullish(), rawOutput: z.string().nullish(),
      timings: z.object({ total: z.number().nullish() }).nullish(), tls: z.object({ authorized: z.boolean().nullish(), error: z.string().nullish() }).nullish(),
    }),
  })),
});
type One = z.infer<typeof answer>["results"][number];

function place({ probe, result: r }: One): Place {
  const name = [COUNTRIES[probe.country] ?? probe.country, probe.city].filter(Boolean).join(", ");
  const seen = { name, ms: r.timings?.total ?? null, ip: r.resolvedAddress ?? null, tls: r.tls ? r.tls.authorized !== false : null };
  if (r.status === "in-progress" || r.status === "offline") return { ...seen, state: "unknown", note: "No answer from this place" };
  if (r.status !== "finished") return { ...seen, state: "down", note: (r.rawOutput ?? "").trim().split("\n")[0]!.slice(0, 120) || "Didn't answer" };
  const code = r.statusCode ?? 0;
  if (seen.tls === false) return { ...seen, state: "down", note: `The certificate isn't valid there${r.tls?.error ? ` (${r.tls.error.slice(0, 60)})` : ""}` };
  // The server is there, it only doesn't like robots.
  if ([401, 403, 429].includes(code)) return { ...seen, state: "up", note: `Answers, but refuses robots (HTTP ${code})` };
  return { ...seen, state: code > 0 && code < 400 ? "up" : "down", note: code ? `HTTP ${code}` : "Didn't answer" };
}

/** https://globalping.io/docs/api.globalping.io. Its results have no public page, only an address nobody can guess. */
export const globalping = (token: string): ReachProvider => ({
  name: "Globalping",
  async check(url, { get, signal, waitMs = WAIT_MS }) {
    const { hostname, pathname, search, protocol } = new URL(url);
    const headers = { accept: "application/json", "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) };
    try {
      const made = await get(API, {
        method: "POST", headers, timeoutMs: 8_000, maxBytes: 100_000, signal,
        body: JSON.stringify({
          type: "http", target: hostname, locations: Object.keys(COUNTRIES).map((country) => ({ country, limit: 1 })),
          measurementOptions: { protocol: protocol === "http:" ? "HTTP" : "HTTPS", request: { method: "GET", path: pathname, ...(search && { query: search.slice(1) }) } },
        }),
      });
      if (made.status !== 202) return null;
      const { id } = asked.parse(JSON.parse(made.body));
      let last: z.infer<typeof answer> | null = null;
      for (let i = 0; i < TRIES && last?.status !== "finished"; i++) {
        await sleep(waitMs, undefined, { signal });
        const res = await get(`${API}/${id}`, { headers, timeoutMs: 8_000, maxBytes: 2_000_000, signal }).catch(() => { signal.throwIfAborted(); return null; });
        // One bad answer in the middle isn't the end.
        if (res?.status === 200) last = answer.parse(JSON.parse(res.body));
      }
      const places = (last?.results ?? []).map(place);
      return places.some((p) => p.state !== "unknown") ? places.sort((a, b) => a.name.localeCompare(b.name)) : null;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  },
});
