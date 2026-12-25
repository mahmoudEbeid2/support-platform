import { createHash } from "node:crypto";
import { sendNotification } from "web-push";
import type { PushKeys } from "./keys";

/** `gone`: the device doesn't exist any more. `again`: worth another try. `stop`: it would fail the same way. */
export class PushError extends Error {
  override name = "PushError";
  constructor(message: string, readonly kind: "gone" | "again" | "stop") {
    super(message);
  }
}

export interface PushTarget { endpoint: string; keys: { p256dh: string; auth: string } }
export interface PushOptions { keys: PushKeys; critical: boolean; tag: string }
export type PushSend = (to: PushTarget, body: string, o: PushOptions) => Promise<void>;

/** A phone that is off for a day still gets the last state of each problem. */
const KEEP_SECONDS = 24 * 3600;

/** What the answer means. The address of a device is as good as a key, so it is never part of the message. */
export function pushProblem(status: number | undefined): PushError {
  if (status === 404 || status === 410) return new PushError("The browser gave up this device.", "gone");
  if (status === 401 || status === 403) return new PushError("The push service didn't accept our keys.", "stop");
  if (status === undefined) return new PushError("The push service could not be reached.", "again");
  return new PushError(`The push service answered ${status}.`, status === 408 || status === 429 || status >= 500 ? "again" : "stop");
}

/** Through the service of the browser: Google, Apple, Mozilla or Microsoft. They can't read what is in it. */
export const sendWebPush: PushSend = async (to, body, { keys, critical, tag }) => {
  try {
    await sendNotification(to, body, {
      vapidDetails: keys, TTL: KEEP_SECONDS, urgency: critical ? "high" : "normal", timeout: 15_000,
      // While a device is off, a newer message of the same problem takes the place of the older one there too.
      topic: createHash("sha256").update(tag).digest("base64url").slice(0, 32),
    });
  } catch (err) {
    throw pushProblem((err as { statusCode?: number }).statusCode);
  }
};
