import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { InboxItem } from "@/core/inbox/service";
import { isQuiet, isRinging, levelOf, loudest, mayPlay, newsSince, readSound, SOUND_DEFAULTS } from "@/ui/sound-rules";
import { leadTab, TabLead, type TabChannel } from "@/ui/tab-lead";

const item = (id: string, extra: Partial<InboxItem> = {}): InboxItem => ({
  id, kind: "monitoring.down", category: "uptime", severity: "critical", title: id, body: "", href: "/", unread: true, at: "2026-12-25T10:00:00.000Z", site: null, siteId: null, over: false, ack: null, ...extra,
});
const on = { ...SOUND_DEFAULTS, on: true };

describe("the tab that speaks", () => {
  const tab = (id: string, extra = {}) => ({ id, visible: false, at: 0, audio: false, ...extra });
  it("is the one someone looks at, then the one they looked at last, and always just one", () => {
    expect(leadTab([tab("a", { at: 9 }), tab("b", { visible: true, at: 1 })], "toast")).toBe("b");
    expect(leadTab([tab("a", { at: 1 }), tab("b", { at: 2 })], "toast")).toBe("b");
    expect(leadTab([tab("b"), tab("a")], "toast")).toBe("a");
    expect(leadTab([], "toast")).toBeNull();
  });
  it("for sounds, is one the browser lets play", () => {
    const tabs = [tab("a", { visible: true, at: 5 }), tab("b", { audio: true })];
    expect(leadTab(tabs, "sound")).toBe("b");
    expect(leadTab(tabs, "toast")).toBe("a");
  });

  /** Channels that hear each other, but not themselves. */
  function room() {
    const all: TabChannel[] = [];
    let now = 0;
    const join = (id: string, extra = {}) => {
      const channel: TabChannel = { onmessage: null, postMessage: (data) => all.forEach((c) => c !== channel && c.onmessage?.({ data })) };
      all.push(channel);
      return new TabLead(tab(id, extra), channel, () => now);
    };
    return { join, wait: (ms: number) => (now += ms) };
  }
  it("changes with who is looked at, and when a tab is closed", () => {
    const { join } = room();
    const a = join("a", { visible: true, at: 1 }), b = join("b");
    expect([a.is("toast"), b.is("toast")]).toEqual([true, false]);
    a.change({ visible: false });
    b.change({ visible: true, at: 2 });
    expect([a.is("toast"), b.is("toast")]).toEqual([false, true]);
    b.leave();
    expect(a.is("toast")).toBe(true);
    // One that opens later hears about the others at once.
    expect(join("c").is("toast")).toBe(false);
  });
  it("is taken over when it crashed without a word", () => {
    const { join, wait } = room();
    const a = join("a"), b = join("b", { visible: true, at: 2 });
    expect(a.is("toast")).toBe(false);
    wait(20_000);
    expect(a.is("toast")).toBe(true);
    b.say();
    expect(a.is("toast")).toBe(false);
  });
  it("is every tab for itself in a browser without channels", () => expect(new TabLead(tab("a"), null).is("sound")).toBe(true));
});

describe("sounds", () => {
  it("are loud for what is critical, and never for tickets and mentions", () => {
    expect(levelOf({ category: "uptime", severity: "critical" })).toBe("critical");
    expect(levelOf({ category: "vault", severity: "critical" })).toBe("critical");
    expect(levelOf({ category: "renewals", severity: "warning" })).toBe("warning");
    expect(levelOf({ category: "content", severity: "critical" })).toBe("warning");
    expect(levelOf({ category: "design", severity: "info" })).toBe("info");
    expect(levelOf({ category: "tickets", severity: "critical" })).toBe("info");
  });
  it("several at once make the strongest one", () => {
    const news = [item("a", { severity: "warning", category: "speed" }), item("b"), item("c", { severity: "info" })];
    expect(loudest(news, on, false)).toBe("critical");
    expect(loudest(news, { ...on, off: ["uptime"] }, false)).toBe("warning");
    expect(loudest([], on, false)).toBeNull();
  });
  it("during the quiet hours only critical ones, unless someone wants all", () => {
    expect(mayPlay(on, { level: "critical" }, true)).toBe(true);
    for (const level of ["warning", "info", "tick"] as const) expect(mayPlay({ ...on, tick: true }, { level }, true)).toBe(false);
    expect(mayPlay({ ...on, quiet: false }, { level: "warning" }, true)).toBe(true);
    const hours = { from: "22:00", to: "07:00", timezone: "Europe/Istanbul" };
    expect(isQuiet(hours, new Date("2026-12-25T20:30:00Z"))).toBe(true);
    expect(isQuiet(hours, new Date("2026-12-25T10:00:00Z"))).toBe(false);
    expect(isQuiet({ ...hours, from: "", to: "" })).toBe(false);
  });
  it("stay off until someone turns them on, and the tick until someone wants it", () => {
    expect(SOUND_DEFAULTS).toMatchObject({ on: null, tick: false, repeat: true, quiet: true });
    expect(mayPlay(SOUND_DEFAULTS, { level: "critical" }, false)).toBe(false);
    expect(mayPlay({ ...on, volume: 0 }, { level: "critical" }, false)).toBe(false);
    expect(mayPlay(on, { level: "tick" }, false)).toBe(false);
  });
  it("the alarm repeats while something is open, and follows the settings", () => {
    const alarms = [{ category: "uptime" as const }];
    expect(isRinging(alarms, on)).toBe(true);
    expect(isRinging([], on)).toBe(false);
    for (const change of [{ repeat: false }, { on: false }, { off: ["uptime" as const] }]) expect(isRinging(alarms, { ...on, ...change })).toBe(false);
  });
  it("settings that make no sense become the default", () => {
    expect(readSound(null)).toEqual(SOUND_DEFAULTS);
    expect(readSound("nonsense")).toEqual(SOUND_DEFAULTS);
    expect(readSound("null")).toEqual(SOUND_DEFAULTS);
    expect(readSound(JSON.stringify({ on: true, volume: 900, off: ["chat", "x"], repeat: "no", tick: true }))).toEqual({ ...SOUND_DEFAULTS, on: true, off: ["chat"], tick: true });
  });
});

describe("what is new", () => {
  it("nothing on the first look, then only what came since, once", () => {
    const first = newsSince(null, [item("a")]);
    expect(first.fresh).toEqual([]);
    const b = item("b", { at: "2026-12-25T10:05:00.000Z" });
    const second = newsSince(first.seen, [b, item("a")]);
    expect(second.fresh).toEqual([b]);
    expect(newsSince(second.seen, [b, item("a")]).fresh).toEqual([]);
  });
  it("not an old one that moved up, nor one that is read or solved", () => {
    const { seen } = newsSince(null, [item("a")]);
    const at = "2026-12-25T10:05:00.000Z";
    expect(newsSince(seen, [item("old", { at: "2026-12-24T10:00:00.000Z" }), item("read", { at, unread: false }), item("solved", { at, over: true })]).fresh).toEqual([]);
    // It began earlier, but was only saved now.
    expect(newsSince(seen, [item("late", { at: "2026-12-25T09:59:30.000Z" })]).fresh).toHaveLength(1);
  });
  it("the first one ever is new too", () => expect(newsSince(newsSince(null, []).seen, [item("a")]).fresh).toHaveLength(1));
});

it("the installed app has the colors of the tokens, and icons that exist", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  const manifest = JSON.parse(readFileSync("src/app/manifest.webmanifest", "utf8"));
  const bg = css.match(/--bg: ([^;]+);/)![1];
  expect(manifest).toMatchObject({ display: "standalone", theme_color: bg, background_color: bg, start_url: "/" });
  expect(manifest.icons.map((i: { purpose: string }) => i.purpose)).toContain("maskable");
  for (const i of manifest.icons) expect(readFileSync(`public${i.src}`).subarray(1, 4).toString()).toBe("PNG");
});
