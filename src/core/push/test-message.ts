import { and, eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { deliveryLog } from "@/core/events/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { checkTestLimit } from "@/core/settings/sending";
import { uuid } from "@/core/validation";
import { sendToDevice } from "./devices";
import { pushSubscriptions } from "./schema";
import { PushError, type PushSend } from "./send";

/** One message to one of the person's own devices, right now. */
export async function sendTestPush(user: CurrentUser, id: string, send?: PushSend) {
  const [d] = await db.select({ name: pushSubscriptions.name }).from(pushSubscriptions).where(and(eq(pushSubscriptions.id, uuid.parse(id)), eq(pushSubscriptions.userId, user.id)));
  if (!d) throw new UserError("Device not found.");
  await checkTestLimit(user);
  const log = (values: Pick<typeof deliveryLog.$inferInsert, "status" | "error">) => db.insert(deliveryLog).values({ workspaceId: user.workspace.id, channel: "push", recipient: `${d.name} of ${user.email}`, about: "test", ...values });
  try {
    await sendToDevice(id, () => ({ id: crypto.randomUUID(), title: "Push works", body: `This is how news arrives on ${d.name}.`, category: "system", severity: "info", url: "/account#devices", tag: "test", eventId: null, ack: false, test: true }), send);
  } catch (err) {
    const said = err instanceof PushError ? err.message : "It could not be sent.";
    await log({ status: "failed", error: said });
    throw new UserError(err instanceof PushError && err.kind === "gone" ? `${said} It is off the list now. Turn push on again there.` : said);
  }
  await log({ status: "sent" });
  return "Sent. It shows on that device in a few seconds.";
}
