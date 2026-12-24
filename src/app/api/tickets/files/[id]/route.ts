import { getUser } from "@/core/auth/session";
import { fileResponse } from "@/core/files/response";
import { isUuid } from "@/core/validation";
import { getFile } from "@/modules/tickets/files";

/** A file of a ticket, for people who can read that ticket. */
export async function GET(req: Request, ctx: RouteContext<"/api/tickets/files/[id]">) {
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  const { id } = await ctx.params;
  const file = isUuid(id) ? await getFile(user, id) : null;
  if (!file) return new Response(null, { status: 404 });
  return fileResponse(req, { key: file.storageKey, name: file.fileName, mime: file.mime, size: file.size });
}
