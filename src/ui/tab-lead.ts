/**
 * Several tabs can be open, and only one of them shows a toast or plays a sound.
 * They tell each other how they are, and each one works out the same answer.
 */
export interface TabState {
  id: string;
  visible: boolean;
  /** When someone last looked at it. */
  at: number;
  /** The browser lets it play sounds: someone clicked in it. */
  audio: boolean;
}
export type TabRole = "toast" | "sound";

/** The tab someone looks at, or looked at last. For sounds, one that may play them goes first. */
export function leadTab(tabs: Iterable<TabState>, role: TabRole): string | null {
  const order = [...tabs].sort((a, b) => (role === "sound" ? Number(b.audio) - Number(a.audio) : 0) || Number(b.visible) - Number(a.visible) || b.at - a.at || (a.id < b.id ? -1 : 1));
  return order[0]?.id ?? null;
}

type Message = { t: "who" } | { t: "here"; tab: TabState } | { t: "bye"; id: string };
export interface TabChannel {
  postMessage(m: Message): void;
  onmessage: ((e: { data: Message }) => void) | null;
}

/** A tab that crashed doesn't say goodbye. Hidden tabs may only speak once a minute, so they get longer. */
const GONE_AFTER = { visible: 12_000, hidden: 150_000 };
export const SAY_EVERY = 4_000;

export class TabLead {
  private others = new Map<string, TabState & { heard: number }>();
  /** `channel` is null in browsers without it: then each tab is on its own. */
  constructor(private me: TabState, private channel: TabChannel | null, private now: () => number = Date.now) {
    if (!channel) return;
    channel.onmessage = ({ data }) => {
      if (data.t === "who") this.say();
      else if (data.t === "bye") this.others.delete(data.id);
      else this.others.set(data.tab.id, { ...data.tab, heard: this.now() });
    };
    channel.postMessage({ t: "who" });
    this.say();
  }
  say() {
    this.channel?.postMessage({ t: "here", tab: this.me });
  }
  change(state: Partial<Omit<TabState, "id">>) {
    this.me = { ...this.me, ...state };
    this.say();
  }
  is(role: TabRole) {
    for (const [id, t] of this.others) if (this.now() - t.heard > GONE_AFTER[t.visible ? "visible" : "hidden"]) this.others.delete(id);
    return leadTab([this.me, ...this.others.values()], role) === this.me.id;
  }
  leave() {
    this.channel?.postMessage({ t: "bye", id: this.me.id });
    if (this.channel) this.channel.onmessage = null;
  }
}
