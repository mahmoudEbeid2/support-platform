import { ZodError } from "zod";
import { getUser } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { sameOrigin } from "@/core/http/same-origin";
import { addDevice, type deviceInput } from "@/core/push/devices";
import type { z } from "zod";

const answer = (status: number) => new Response(null, { status });

/** The browser gave a device a new address, and there is no page open to say so. */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return answer(400);
  const user = await getUser();
  if (!user) return answer(401);
  const body = (await req.json().catch(() => null)) as z.input<typeof deviceInput> | null;
  try {
    await addDevice(user, body!, { userAgent: req.headers.get("user-agent") ?? "" });
  } catch (err) {
    if (err instanceof ZodError || err instanceof UserError) return answer(400);
    throw err;
  }
  return answer(204);
}
