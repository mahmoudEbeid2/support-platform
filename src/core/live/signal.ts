import { sql } from "drizzle-orm";
import type { Executor } from "@/core/db/client";

/** That something changed, never what: whoever is told looks it up with their own rights. `w` is the workspace. */
export type Signal = { w: string } & (
  | { t: "chat" }
  /** This person read something, maybe in another tab. */
  | { t: "read"; u: string }
  | { t: "typing"; site: string | null; u: string; name: string }
  | { t: "inbox"; u: string }
  | { t: "onboarding"; site: string }
  | { t: "ticket"; number: number; site: string | null }
);
export const LIVE_CHANNEL = "live";

/** Heard once the transaction is saved, and not at all when it fails. */
export const signal = async (ex: Executor, s: Signal) => void (await ex.execute(sql`select pg_notify(${LIVE_CHANNEL}, ${JSON.stringify(s)})`));
