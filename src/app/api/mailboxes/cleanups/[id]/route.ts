import { getUser } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { getCleanup } from "@/modules/vault/cleanup/service";

/** How a clean-up of a mailbox is going, for the open window. */
export async function GET(_: Request, ctx: RouteContext<"/api/mailboxes/cleanups/[id]">) {
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  try {
    return Response.json(await getCleanup(user, (await ctx.params).id), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof UserError) return new Response(null, { status: 404 });
    throw err;
  }
}
