import { getUser } from "@/core/auth/session";
import { sameOrigin } from "@/core/http/same-origin";
import { isUuid } from "@/core/validation";
import { GENERAL } from "@/modules/chat/constants";
import { tellTyping } from "@/modules/chat/service";

/** "Rahma is typing…". Not an action: those wait for each other. */
export async function POST(req: Request) {
  const user = await getUser();
  const channel = new URL(req.url).searchParams.get("channel");
  if (!user) return new Response(null, { status: 401 });
  if (!sameOrigin(req) || !channel || (channel !== GENERAL && !isUuid(channel))) return new Response(null, { status: 400 });
  await tellTyping(user, channel === GENERAL ? null : channel).catch(() => undefined);
  return new Response(null, { status: 204 });
}
