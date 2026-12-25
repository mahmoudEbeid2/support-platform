import { UserError } from "@/core/errors";
import { getUser } from "@/core/auth/session";
import { ackEvent } from "@/core/events/inbox";
import { sameOrigin } from "@/core/http/same-origin";
import { markRead } from "@/core/inbox/service";
import { isUuid } from "@/core/validation";

const answer = (status: number) => new Response(null, { status });

/** From a push notification, without a page: "I'm on it" (`ack`) and that it was opened (`read`). */
export async function POST(req: Request, { params }: RouteContext<"/api/events/[id]/[what]">) {
  const { id, what } = await params;
  if (!sameOrigin(req) || !isUuid(id) || (what !== "ack" && what !== "read")) return answer(400);
  const user = await getUser();
  if (!user) return answer(401);
  try {
    if (what === "ack") await ackEvent(user, id);
    await markRead(user, { eventId: id });
  } catch (err) {
    if (err instanceof UserError) return answer(403);
    throw err;
  }
  return answer(204);
}
