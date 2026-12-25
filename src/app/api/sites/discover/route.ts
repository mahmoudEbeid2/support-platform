import { errorMessage } from "@/core/actions";
import { getUser } from "@/core/auth/session";
import { sameOrigin } from "@/core/http/same-origin";
import { discoverForNewSite } from "@/core/sites/service";

/** For the new-site page. Not an action: those can't be cancelled, and a new one waits for the last. */
export async function POST(req: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
  if (!sameOrigin(req)) return new Response(null, { status: 400 });
  const domain = (await req.text()).slice(0, 300);
  try {
    return Response.json(await discoverForNewSite(user, domain, req.signal));
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 422 });
  }
}
