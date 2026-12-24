import { getUser } from "@/core/auth/session";
import { isInboxTab } from "@/core/inbox/constants";
import { getInbox } from "@/core/inbox/service";

/** For the bell in the top bar. */
export async function GET(req: Request) {
  const user = await getUser();
  if (!user) return Response.json(null, { status: 401 });
  const tab = new URL(req.url).searchParams.get("tab");
  return Response.json(await getInbox(user, isInboxTab(tab) ? tab : "all"), { headers: { "Cache-Control": "no-store" } });
}
