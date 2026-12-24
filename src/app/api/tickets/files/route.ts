import type { ReadableStream } from "node:stream/web";
import { errorMessage } from "@/core/actions";
import { getUser } from "@/core/auth/session";
import { uploadFile } from "@/modules/tickets/files";

/** Another site must not upload with the cookies of someone who visits it. */
const sameOrigin = (req: Request) => {
  const from = req.headers.get("sec-fetch-site");
  if (from) return from === "same-origin";
  const origin = req.headers.get("origin");
  return !!origin && URL.canParse(origin) && new URL(origin).host === req.headers.get("host");
};

/** One file as the plain body, and its name in the address. So it goes to the disk without waiting in memory. */
export async function POST(req: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
  if (!sameOrigin(req) || !req.body) return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    return Response.json(await uploadFile(user, new URL(req.url).searchParams.get("name") ?? "", req.body as ReadableStream));
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 400 });
  }
}
