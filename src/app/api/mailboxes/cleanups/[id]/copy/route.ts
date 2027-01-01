import { Readable } from "node:stream";
import { confirmedNow } from "@/core/auth/confirm-cookie";
import { getUser } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { copyOf } from "@/modules/vault/cleanup/copy";

/** The emails of a preview as a zip of .mbox files, straight from the mail server. */
export async function GET(_: Request, ctx: RouteContext<"/api/mailboxes/cleanups/[id]/copy">) {
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  try {
    const { name, stream } = await copyOf(user, (await ctx.params).id, await confirmedNow(user));
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof UserError) return new Response(err.message, { status: 409, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    throw err;
  }
}
