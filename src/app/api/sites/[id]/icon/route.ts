import { getUser } from "@/core/auth/session";
import { can } from "@/core/permissions/can";
import { getSiteIcon } from "@/core/sites/icons";
import { isUuid } from "@/core/validation";

/** The icon of a site, from our own copy. */
export async function GET(_: Request, ctx: RouteContext<"/api/sites/[id]/icon">) {
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  const { id } = await ctx.params;
  const icon = isUuid(id) && can(user, "core.sites.read") ? await getSiteIcon(user, id) : null;
  if (!icon) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(icon.data), {
    headers: {
      "Content-Type": icon.contentType,
      "Cache-Control": "private, max-age=2592000, immutable",
      // It comes from someone else's site, and an SVG opened on its own can run scripts.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
