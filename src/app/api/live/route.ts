import { getUser } from "@/core/auth/session";
import { getLiveStatus } from "@/core/jobs/service";

export const dynamic = "force-dynamic";

/** For the "Live · next check in 2:41" in the top bar. */
export async function GET() {
  const user = await getUser();
  if (!user) return Response.json(null, { status: 401 });
  return Response.json(await getLiveStatus(user), { headers: { "Cache-Control": "no-store" } });
}
