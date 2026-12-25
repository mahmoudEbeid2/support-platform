import type { CurrentUser } from "@/core/permissions/can";
import { arrive, listen, whoIsOnline, type Heard } from "./hub";
import type { Signal } from "./signal";

/** What the open page can hear. `id`: where to go on after the connection was lost. */
export interface LiveEvent { event: string; data: unknown; id?: number }

/** What the modules know. Every answer is made with the rights of `user`, who was looked up just before. */
export interface LiveSources {
  /** Someone for the "Online now" list, who can see that list too. */
  isTeam(user: CurrentUser): boolean;
  /** Where a new connection starts. */
  cursor(user: CurrentUser): Promise<number>;
  /** Everything after `after` that this person may see. `reset`: too much, load the page again. */
  changes(user: CurrentUser, after: number): Promise<{ cursor: number; events: LiveEvent[]; reset: boolean }>;
  /** Null: nothing for this person. */
  about(user: CurrentUser, s: Signal): Promise<LiveEvent | null> | LiveEvent | null;
  unread(user: CurrentUser): Promise<unknown>;
}

const PING_SECONDS = 25;
/** The browser connects again by itself, and is asked who it is again. */
const MAX_MINUTES = 60;
/** Answers that wait for a browser that doesn't take them. */
const MAX_WAITING = 500;

export function liveStream({ load, first, after, sources, signal }: { load: () => Promise<CurrentUser | null>; first: CurrentUser; after: number | null; sources: LiveSources; signal: AbortSignal }) {
  const encoder = new TextEncoder();
  let stop = () => {};
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        let open = true;
        const write = (text: string) => {
          if (!open) return;
          if ((controller.desiredSize ?? 0) < -MAX_WAITING) return stop();
          controller.enqueue(encoder.encode(text));
        };
        const send = ({ event, data, id }: LiveEvent) => write(`${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

        let cursor = after;
        // What happened since the last look. One look answers all of it.
        const news = { chat: false, unread: false, online: false, hello: true, ping: false, signals: [] as Signal[] };
        let busy = false;
        const look = async () => {
          if (busy) return;
          busy = true;
          try {
            while (open && (news.chat || news.unread || news.online || news.hello || news.ping || news.signals.length)) {
              const now = { ...news };
              Object.assign(news, { chat: false, unread: false, online: false, hello: false, ping: false, signals: [] });
              // Rights can change at any time, so they are looked up for every piece of news.
              const user = await load();
              if (!user) return stop();
              const team = sources.isTeam(user);
              if (now.hello) {
                cursor ??= await sources.cursor(user);
                send({ event: "hello", id: cursor, data: { cursor } });
              }
              if (now.hello || now.chat) {
                const found = await sources.changes(user, cursor!);
                // More came while the page was closed than makes sense to send.
                if (found.reset) send({ event: "reset", data: {}, id: found.cursor });
                else for (const e of found.events) send(e);
                cursor = found.cursor;
              }
              if (now.hello || now.chat || now.unread) send({ event: "unread", data: await sources.unread(user) });
              if (team && (now.hello || now.online)) send({ event: "online", data: whoIsOnline(user.workspace.id) });
              for (const s of now.signals) {
                const e = await sources.about(user, s);
                if (e) send(e);
              }
              if (now.ping) write(": ping\n\n");
            }
          } catch (err) {
            console.error("[live]", (err as Error).message);
            // It connects again and goes on where it was.
            stop();
          } finally {
            busy = false;
          }
        };

        const { workspace, id, name, email } = first;
        const hear = (s: Heard) => {
          if (s.t === "bye") return stop();
          if (s.t === "resync") Object.assign(news, { chat: true, unread: true });
          else if (s.w !== workspace.id) return;
          else if (s.t === "chat") news.chat = true;
          else if (s.t === "online") news.online = true;
          else if (s.t === "read") {
            if (s.u !== id) return;
            news.unread = true;
          } else if ((s.t === "inbox" && s.u !== id) || (s.t === "typing" && s.u === id)) return;
          else news.signals.push(s);
          void look();
        };
        const leave = sources.isTeam(first) ? arrive(workspace.id, { id, name: name || email }) : () => {};
        const silence = listen(hear);
        const ping = setInterval(() => {
          news.ping = true;
          void look();
        }, PING_SECONDS * 1000);
        const end = setTimeout(() => stop(), MAX_MINUTES * 60_000);
        stop = () => {
          if (!open) return;
          open = false;
          silence();
          leave();
          clearInterval(ping);
          clearTimeout(end);
          signal.removeEventListener("abort", stop);
          try {
            controller.close();
          } catch { /* The browser closed it first. */ }
        };
        signal.addEventListener("abort", stop);
        if (signal.aborted) return stop();
        write("retry: 2000\n\n");
        void look();
      },
      cancel: () => stop(),
    },
    { highWaterMark: 0 },
  );
}

export const STREAM_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // `no-transform`: compressing would hold the messages back.
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};
