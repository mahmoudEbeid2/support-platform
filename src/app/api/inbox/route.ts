import { getUser } from "@/core/auth/session";
import { getInbox } from "@/core/inbox/service";

/** For the bell in the top bar. */
export async function GET() {
  const user = await getUser();
  if (!user) return Response.json(null, { status: 401 });
  return Response.json(await getInbox(user), { headers: { "Cache-Control": "no-store" } });
}
