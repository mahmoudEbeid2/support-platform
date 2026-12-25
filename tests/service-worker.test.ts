import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const CODE = readFileSync("public/sw.js", "utf8");
const ORIGIN = "https://support.test";

/** The real file, in a browser that is only as big as it needs. */
function worker(o: { tabs?: { url: string; focused?: boolean; visibilityState?: string; stuck?: boolean }[]; answer?: number | "offline" } = {}) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const tabs = (o.tabs ?? []).map(({ stuck, ...t }) => ({ focused: false, visibilityState: "hidden", ...t, focus: vi.fn(async () => {}), navigate: vi.fn(async () => { if (stuck) throw new TypeError("not controlled"); }) }));
  const openWindow = vi.fn(async () => {});
  const showNotification = vi.fn<(title: string, options: Record<string, unknown>) => Promise<void>>(async () => {});
  const subscribe = vi.fn(async () => ({ toJSON: () => ({ endpoint: "https://fcm.googleapis.com/new", keys: { p256dh: "a", auth: "b" } }) }));
  const fetch = vi.fn<(url: string, o: { method: string; credentials: string; body?: string }) => Promise<{ ok: boolean }>>(async () => {
    if (o.answer === "offline") throw new TypeError("offline");
    return { ok: (o.answer ?? 204) < 300 };
  });
  const self = {
    location: { origin: ORIGIN }, addEventListener: (type: string, fn: (e: unknown) => void) => void (handlers[type] = fn), skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => {}), matchAll: async () => tabs, openWindow }, registration: { showNotification, pushManager: { subscribe } },
  };
  runInNewContext(CODE, { self, fetch, URL, encodeURIComponent });
  const fire = async (type: string, event: object = {}) => {
    let work: Promise<unknown> = Promise.resolve();
    handlers[type]!({ waitUntil: (p: Promise<unknown>) => (work = p), ...event });
    await work;
  };
  const push = async (data: object | null) => {
    await fire("push", { data: data && { json: () => data } });
    const [title, options] = showNotification.mock.lastCall!;
    return { title, options };
  };
  const click = async (data: object, action = "") => {
    const close = vi.fn();
    await fire("notificationclick", { action, notification: { data, close } });
    expect(close).toHaveBeenCalled();
  };
  return { tabs, openWindow, fetch, subscribe, fire, push, click, self, handlers };
}
const down = { id: "n1", title: "example.com is down", body: "Example · HTTP 503", category: "uptime", severity: "critical", url: "/sites/1/uptime", tag: "uptime:1", eventId: "e1", ack: true };

describe("a push message", () => {
  it("is shown with its tag, and a critical one stays until someone does something", async () => {
    const { title, options } = await worker().push(down);
    expect(title).toBe("example.com is down");
    expect(options).toMatchObject({ body: "Example · HTTP 503", tag: "uptime:1", renotify: true, requireInteraction: true, silent: false, data: { url: "/sites/1/uptime", eventId: "e1" } });
    expect((options.actions as { action: string }[]).map((a) => a.action)).toEqual(["open", "ack"]);
  });
  it("has no “I'm on it” when there is nothing to take, and goes away by itself", async () => {
    const { options } = await worker().push({ ...down, severity: "info", ack: false });
    expect(options).toMatchObject({ requireInteraction: false });
    expect(options.actions).toHaveLength(1);
  });
  it("makes no second sound while someone looks at the app", async () => {
    const w = worker({ tabs: [{ url: `${ORIGIN}/`, visibilityState: "visible" }] });
    expect((await w.push(down)).options).toMatchObject({ silent: true });
    expect((await w.push(down)).options).not.toHaveProperty("vibrate");
    expect((await w.push({ ...down, test: true })).options).toMatchObject({ silent: false });
  });
  it("without anything readable in it still shows something, and never leads elsewhere", async () => {
    expect((await worker().push(null)).title).toBe("Support");
    expect((await worker().push({ ...down, url: "https://evil.example.net/x" })).options.data).toMatchObject({ url: "/" });
    expect((await worker().push({ ...down, url: "javascript:alert(1)" })).options.data).toMatchObject({ url: "/" });
  });
});

describe("a click", () => {
  const data = { url: "/sites/1/uptime", eventId: "e1" };
  it("brings the open tab to the page, and says that it was opened", async () => {
    const w = worker({ tabs: [{ url: `${ORIGIN}/a` }, { url: `${ORIGIN}/b`, focused: true }] });
    await w.click(data);
    expect(w.tabs[1]!.focus).toHaveBeenCalled();
    expect(w.tabs[1]!.navigate).toHaveBeenCalledWith("/sites/1/uptime");
    expect(w.tabs[0]!.focus).not.toHaveBeenCalled();
    expect(w.openWindow).not.toHaveBeenCalled();
    expect(w.fetch).toHaveBeenCalledWith("/api/events/e1/read", { method: "POST", credentials: "same-origin" });
  });
  it("doesn't load a page again that is there already", async () => {
    const w = worker({ tabs: [{ url: `${ORIGIN}/sites/1/uptime` }] });
    await w.click(data, "open");
    expect(w.tabs[0]!.focus).toHaveBeenCalled();
    expect(w.tabs[0]!.navigate).not.toHaveBeenCalled();
  });
  it("opens a window when there is no tab, or the tab can't be moved", async () => {
    for (const tabs of [[], [{ url: `${ORIGIN}/a`, stuck: true }]]) {
      const w = worker({ tabs });
      await w.click(data);
      expect(w.openWindow).toHaveBeenCalledWith("/sites/1/uptime");
    }
  });
  it("on “I'm on it” tells the server and opens nothing", async () => {
    const w = worker();
    await w.click(data, "ack");
    expect(w.fetch.mock.calls.map((c) => c[0])).toEqual(["/api/events/e1/ack"]);
    expect(w.openWindow).not.toHaveBeenCalled();
  });
  it.each([401, 403, "offline" as const])("on “I'm on it” opens the page when the answer is %s", async (answer) => {
    const w = worker({ answer });
    await w.click(data, "ack");
    expect(w.openWindow).toHaveBeenCalledWith("/sites/1/uptime");
  });
});

it("a device that got a new address says so, with the old one", async () => {
  const w = worker();
  await w.fire("pushsubscriptionchange", { oldSubscription: { endpoint: "https://fcm.googleapis.com/old", options: { userVisibleOnly: true } }, newSubscription: null });
  expect(w.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true });
  expect(JSON.parse(w.fetch.mock.calls[0]![1].body!)).toEqual({ endpoint: "https://fcm.googleapis.com/new", keys: { p256dh: "a", auth: "b" }, old: "https://fcm.googleapis.com/old" });
});

it("keeps nothing of the app", () => {
  expect(Object.keys(worker().handlers).sort()).toEqual(["activate", "install", "notificationclick", "push", "pushsubscriptionchange"]);
  expect(CODE).not.toMatch(/caches/);
});
