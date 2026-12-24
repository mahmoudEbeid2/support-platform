import { getUser } from "@/core/auth/session";
import { errorMessage } from "@/core/actions";
import { isUuid } from "@/core/validation";
import { TICKET_TYPES } from "@/modules/tickets/constants";
import { previewRoute } from "@/modules/tickets/service";

/** Who would get a new ticket, and who else could. */
export async function GET(req: Request) {
  const user = await getUser();
  if (!user) return Response.json(null, { status: 401 });
  const params = new URL(req.url).searchParams;
  const site = params.get("site");
  const type = TICKET_TYPES.find((t) => t === params.get("type"));
  if (!type || (site && !isUuid(site))) return Response.json(null, { status: 400 });
  try {
    return Response.json(await previewRoute(user, site || null, type), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 403 });
  }
}
