import { getUserLoader } from "@/core/auth/session";
import { liveStream, STREAM_HEADERS, type LiveSources } from "@/core/live/stream";
import { onboardingNews } from "@/core/sites/onboarding/service";
import { chatLive } from "@/modules/chat/live";
import { mayDo } from "@/modules/tickets/access";

export const dynamic = "force-dynamic";

const sources: LiveSources = {
  ...chatLive,
  about(user, s) {
    // The bell asks for its news itself.
    if (s.t === "inbox") return { event: "inbox", data: {} };
    if (s.t === "onboarding") return onboardingNews(user, s);
    if (s.t === "ticket") return mayDo(user, "read", s.site) ? { event: "ticket", data: { number: s.number } } : null;
    return chatLive.typing(user, s);
  },
};

/** Everything that happens while a page is open. The browser connects again by itself and says where it was. */
export async function GET(req: Request) {
  const load = await getUserLoader();
  const user = await load?.();
  if (!load || !user) return new Response(null, { status: 401 });
  // After a lost connection the header is newer than the address.
  const after = Number(req.headers.get("last-event-id") || new URL(req.url).searchParams.get("after") || NaN);
  return new Response(liveStream({ load, first: user, after: Number.isSafeInteger(after) && after >= 0 ? after : null, sources, signal: req.signal }), { headers: STREAM_HEADERS });
}
