import { getUser } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { isUuid } from "@/core/validation";
import { GENERAL } from "@/modules/chat/constants";
import { changesAfter, listMessages, searchMessages } from "@/modules/chat/service";

/** Messages of one channel: older or newer ones, those with some words, or what changed `since`. */
export async function GET(req: Request) {
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  const q = new URL(req.url).searchParams;
  const channel = q.get("channel");
  if (!channel || (channel !== GENERAL && !isUuid(channel))) return new Response(null, { status: 400 });
  const siteId = channel === GENERAL ? null : channel;
  const number = (name: string) => {
    const n = Number(q.get(name) || NaN);
    return Number.isSafeInteger(n) ? n : undefined;
  };
  try {
    const words = q.get("q");
    const since = number("since");
    const answer = words !== null ? { messages: await searchMessages(user, siteId, words) }
      : since !== undefined ? await changesAfter(user, since, siteId)
        : await listMessages(user, siteId, { before: number("before"), around: number("around"), after: number("after") });
    return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof UserError) return new Response(null, { status: 404 });
    throw err;
  }
}
