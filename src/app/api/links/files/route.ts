import type { ReadableStream } from "node:stream/web";
import { z } from "zod";
import { errorMessage } from "@/core/actions";
import { getUser } from "@/core/auth/session";
import { sameOrigin } from "@/core/http/same-origin";
import { FILE_ROLES } from "@/modules/links/constants";
import { uploadLinkFile } from "@/modules/links/files";

/** One picture as the plain body, and its name and place in the address. */
export async function POST(req: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const role = z.enum(FILE_ROLES).safeParse(params.get("role"));
  if (!sameOrigin(req) || !req.body || !role.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    return Response.json(await uploadLinkFile(user, role.data, params.get("name") ?? "", req.body as ReadableStream));
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 400 });
  }
}
