import type { ReadableStream } from "node:stream/web";
import { errorMessage } from "@/core/actions";
import { sameOrigin } from "@/core/http/same-origin";
import { getUser } from "@/core/auth/session";
import { uploadChatFile } from "@/modules/chat/files";

/** One file as the plain body, and its name in the address. So it goes to the disk without waiting in memory. */
export async function POST(req: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
  if (!sameOrigin(req) || !req.body) return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    return Response.json(await uploadChatFile(user, new URL(req.url).searchParams.get("name") ?? "", req.body as ReadableStream));
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 400 });
  }
}
