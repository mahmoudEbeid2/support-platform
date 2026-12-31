import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { ackEvent } from "@/core/events/inbox";
import { deliveryLog, events, notifications } from "@/core/events/schema";
import { closeEvents, emitEvent } from "@/core/events/service";
import { getInbox, markRead } from "@/core/inbox/service";
import { listen, listening, stopListening } from "@/core/live/hub";
import { liveStream, type LiveSources } from "@/core/live/stream";
import { loadCurrentUser } from "@/core/auth/context";
import { saveQuietHours, setMute } from "@/core/notifications/rules/service";
import { notificationRules } from "@/core/notifications/schema";
import { dispatchNotifications, recentNotifications, type Senders } from "@/core/notifications/service";
import type { CurrentUser } from "@/core/permissions/can";
import { deviceName } from "@/core/push/device-name";
import { addDevice, listDevices, removeDevice, renameDevice, sendToDevice } from "@/core/push/devices";
import { generatePushKeys, pushKeys, pushSettings, removePushKeys, savePushContact } from "@/core/push/keys";
import type { PushPayload } from "@/core/push/message";
import { pushSubscriptions } from "@/core/push/schema";
import { pushProblem, type PushOptions, type PushTarget } from "@/core/push/send";
import { sendTestPush } from "@/core/push/test-message";
import { rotateSecrets } from "@/core/secrets/rotate";
import { workspaceSecrets } from "@/core/secrets/schema";
import { removeSecret, type SendingSecret } from "@/core/settings/sending";
import { users, workspaceMembers } from "@/core/users/schema";
import { workspaceSettings } from "@/core/workspaces/schema";
import { sendMessage, markChannelRead } from "@/modules/chat/service";
import { createTicket } from "@/modules/tickets/service";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const yes = { confirmed: true };
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const KEYS = { p256dh: "fake-p256dh-key", auth: "fake-auth-key" };
const address = () => `https://fcm.googleapis.com/fcm/send/${unique("fake")}`;
const message = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

let ws: Awaited<ReturnType<typeof setupWorkspace>>;
let owner: CurrentUser;
const id = () => ws.workspace.id;
const quietSenders: Senders = { email: async () => {}, telegram: async () => {}, push: async () => {} };
beforeEach(async () => {
  for (const name of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) vi.stubEnv(name, "");
  while (await dispatchNotifications(quietSenders));
  ws = await setupWorkspace();
  owner = ws.owner.ctx;
});
afterEach(() => vi.unstubAllEnvs());

const ready = () => generatePushKeys(owner, {}, yes);
async function device(user: CurrentUser, endpoint = address()) {
  await addDevice(user, { endpoint, keys: KEYS }, { userAgent: WINDOWS });
  return (await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint)))[0]!;
}
/** The real sender, with a push service that remembers what it got. */
function service(fail?: number) {
  const got: { to: PushTarget; news: PushPayload; o: PushOptions; text: string }[] = [];
  const send = async (to: PushTarget, text: string, o: PushOptions) => {
    got.push({ to, news: JSON.parse(text), o, text });
    if (fail) throw pushProblem(fail);
  };
  const senders: Senders = { ...quietSenders, push: (d, make) => sendToDevice(d, make, send) };
  return { got, send, run: async () => { while (await dispatchNotifications(senders)); } };
}
const down = (siteId: string, extra = {}) => emitEvent(db, { workspaceId: id(), siteId, module: "monitoring", type: "monitoring.site_down", dedupeKey: unique("d"), payload: { check: "http", cause: "HTTP 503", attempts: 1, since: new Date().toISOString() }, ...extra });
const slow = (siteId: string) => emitEvent(db, { workspaceId: id(), siteId, module: "monitoring", type: "monitoring.check_failing", dedupeKey: unique("s"), payload: { check: "slow", cause: "9 s", since: new Date().toISOString() } });
const waiting = () => db.select().from(notifications).where(and(eq(notifications.workspaceId, id()), eq(notifications.channel, "push")));

describe("the keys", () => {
  it("are made here, and the private one never comes back or into the log", async () => {
    expect(await pushSettings(owner)).toMatchObject({ ready: false, secret: { source: null } });
    await generatePushKeys(owner, { subject: "ops@example.com" }, yes);
    const keys = (await pushKeys(id()))!;
    expect(keys.subject).toBe("mailto:ops@example.com");
    expect(keys.publicKey).toMatch(/^[\w-]{80,}$/);
    const [secret] = await db.select().from(workspaceSecrets).where(eq(workspaceSecrets.workspaceId, id()));
    expect(secret).toMatchObject({ name: "vapid_private_key", valueEnc: expect.stringMatching(/^v1\./) });
    const page = await pushSettings(owner);
    expect(page).toMatchObject({ ready: true, publicKey: keys.publicKey, subject: "mailto:ops@example.com", secret: { source: "dashboard", broken: false } });
    const log = await db.select().from(activityLog).where(eq(activityLog.workspaceId, id())).orderBy(activityLog.createdAt);
    const all = JSON.stringify([page, log, secret, await db.select().from(workspaceSettings).where(eq(workspaceSettings.workspaceId, id()))]);
    expect(all).not.toContain(keys.privateKey);
    expect(JSON.stringify(page)).not.toContain("v1.");
    expect(log.at(-1)).toMatchObject({ action: "settings.push", data: { pushKeys: "made" } });
  });

  it("only for an Owner who just typed their password", async () => {
    const admin = (await ws.add("admin")).ctx;
    for (const p of [pushSettings(admin), generatePushKeys(admin, {}, yes), removePushKeys(admin, yes), savePushContact(admin, "", yes)]) expect(await message(p)).toContain("Only an Owner");
    await expect(ready().then(() => generatePushKeys(owner, {}, { confirmed: false }))).rejects.toMatchObject({ name: "ConfirmError" });
    // Not through the email settings either, which an Admin may change.
    expect(await message(removeSecret(admin, "vapid_private_key" as SendingSecret, yes))).toBe("Unknown setting.");
    expect(await pushKeys(id())).not.toBeNull();
  });

  it("come from the server env when there are none here, always as a pair", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "fake-public");
    expect(await pushKeys(id())).toBeNull();
    vi.stubEnv("VAPID_PRIVATE_KEY", "fake-private");
    vi.stubEnv("VAPID_SUBJECT", "mailto:env@example.com");
    expect(await pushKeys(id())).toEqual({ publicKey: "fake-public", privateKey: "fake-private", subject: "mailto:env@example.com" });
    const page = await pushSettings(owner);
    expect(page.secret.source).toBe("env");
    expect(JSON.stringify(page)).not.toContain("fake-private");
    await ready();
    expect((await pushKeys(id()))!.publicKey).not.toBe("fake-public");
    await removePushKeys(owner, yes);
    expect((await pushKeys(id()))!.publicKey).toBe("fake-public");
  });

  it("need a contact the push services can use", async () => {
    for (const bad of ["nobody", "http://example.com", "mailto:nobody", "javascript:alert(1)"]) expect(await message(savePushContact(owner, bad, yes)), bad).toContain("Use an email address");
    vi.stubEnv("AUTH_URL", "http://localhost");
    expect(await message(generatePushKeys(owner, { subject: "" }, yes))).toContain("contact address");
  });

  it("can't be made without VAULT_KEY", async () => {
    vi.stubEnv("VAULT_KEY", "");
    expect(await message(ready())).toContain("isn't set up");
    expect((await pushSettings(owner)).locked).toContain("VAULT_KEY");
  });
});

describe("devices", () => {
  it("are saved with closed keys, and the list never says the address", async () => {
    expect(await message(device(owner))).toContain("aren't set up yet");
    await ready();
    const d = await device(owner);
    expect(d).toMatchObject({ name: "Chrome on Windows", keysEnc: expect.stringMatching(/^v1\./) });
    expect(d.keysEnc).not.toContain(KEYS.auth);
    const list = await listDevices(owner);
    expect(list.devices).toMatchObject([{ id: d.id, name: "Chrome on Windows", outdated: false }]);
    expect(JSON.stringify(list)).not.toContain(d.endpoint);
    expect(JSON.stringify(list)).not.toContain("v1.");
  });

  it("the same browser stays one, and belongs to whoever turned it on last", async () => {
    await ready();
    const first = await device(owner);
    await renameDevice(owner, first.id, "My laptop");
    expect(await device(owner, first.endpoint)).toMatchObject({ id: first.id, name: "My laptop" });
    const other = (await ws.add("developer")).ctx;
    await device(other, first.endpoint);
    expect((await listDevices(owner)).devices).toHaveLength(0);
    expect((await listDevices(other)).devices).toMatchObject([{ name: "Chrome on Windows" }]);
    // A new address from the browser keeps the name.
    const next = address();
    await addDevice(other, { endpoint: next, keys: KEYS, old: first.endpoint }, { userAgent: WINDOWS });
    expect(await db.select({ e: pushSubscriptions.endpoint }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, other.id))).toEqual([{ e: next }]);
  });

  it("only at the push services of browsers", async () => {
    await ready();
    for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://169.254.169.254/x", "https://localhost/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x"]) expect(await message(device(owner, bad)), bad).toContain("push service we don't know");
    for (const good of ["https://updates.push.services.mozilla.com/wpush/v2/", "https://web.push.apple.com/", "https://wns2-par02p.notify.windows.com/w/?token="]) expect(await message(device(owner, good + unique("x")))).toBe("ok");
  });

  it("are changed only by their owner", async () => {
    await ready();
    const d = await device(owner);
    const other = (await ws.add("admin")).ctx;
    expect(await message(renameDevice(other, d.id, "x"))).toBe("Device not found.");
    expect(await message(sendTestPush(other, d.id))).toBe("Device not found.");
    await removeDevice(other, d.id);
    expect((await listDevices(owner)).devices).toHaveLength(1);
    await removeDevice(owner, d.id);
    expect((await listDevices(owner)).devices).toHaveLength(0);
  });

  it.each([
    [WINDOWS, false, "Chrome on Windows"], [WINDOWS + " Edg/140.0", false, "Edge on Windows"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)", false, "iPhone"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15", true, "iPad"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15", false, "Safari on Mac"],
    ["Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36", false, "Chrome on Android"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", false, "Firefox on Linux"], ["", false, "Unknown device"],
  ])("get a name: %#", (ua, touch, name) => expect(deviceName(ua, touch)).toBe(name));

  it("get the new vault key with vault:rotate", async () => {
    await ready();
    const d = await device(owner);
    const [key, next] = [Buffer.alloc(32, 7), Buffer.alloc(32, 9)];
    expect((await rotateSecrets(key, next)).map((r) => r.place)).toContain("push_subscriptions.keys_enc");
    vi.stubEnv("VAULT_KEY", next.toString("base64"));
    const s = service();
    await sendTestPush(owner, d.id, s.send);
    expect(s.got[0]!.to.keys).toEqual(KEYS);
    await rotateSecrets(next, key);
  });
});

describe("sending", () => {
  let site: { id: string };
  beforeEach(async () => {
    await ready();
    site = await addSite(owner, `${unique("s")}.example.com`);
    owner = await reload(owner);
  });

  it("critical news goes to every device of the person, short and with one tag for the problem", async () => {
    const [a, b] = [await device(owner), await device(owner)];
    const s = service();
    await down(site.id);
    await s.run();
    expect(s.got.map((g) => g.to.endpoint).sort()).toEqual([a.endpoint, b.endpoint].sort());
    expect(s.got[0]).toMatchObject({ to: { keys: KEYS }, o: { critical: true }, news: { category: "uptime", severity: "critical", tag: `uptime:${site.id}`, ack: true, url: expect.stringMatching(/^\/sites\//), body: expect.stringContaining("HTTP 503") } });
    expect(s.got[0]!.news.title).toMatch(/^\S+\.example\.com is down$/);
    expect((await listDevices(owner)).devices[0]!.lastUsedAt).not.toBeNull();
    // Its end takes the place of the message.
    await emitEvent(db, { workspaceId: id(), siteId: site.id, module: "monitoring", type: "monitoring.site_up", dedupeKey: unique("u"), payload: { since: new Date().toISOString(), until: new Date().toISOString() } });
    await s.run();
    expect(s.got.at(-1)!.news).toMatchObject({ tag: `uptime:${site.id}`, severity: "info", ack: false });
  });

  it("warnings don't, unless a rule says so", async () => {
    await device(owner);
    await slow(site.id);
    expect(await waiting()).toHaveLength(0);
  });

  it("the same news once, also when several rules match", async () => {
    await device(owner);
    await db.insert(notificationRules).values({ workspaceId: id(), category: "uptime", targets: [{ type: "everyone" }], channels: ["push", "in_app"] });
    await down(site.id, { dedupeKey: "one-incident" });
    await down(site.id, { dedupeKey: "one-incident" });
    expect(await waiting()).toHaveLength(1);
  });

  it("follows what the person muted, but never for a site that is down", async () => {
    await device(owner);
    await setMute(owner, "renewals", "push", true);
    await setMute(owner, "uptime", "push", true);
    await emitEvent(db, { workspaceId: id(), siteId: site.id, module: "monitoring", type: "monitoring.expiry_urgent", dedupeKey: unique("e"), payload: { kind: "domain", name: "x.example.com", daysLeft: 1, expiresAt: new Date().toISOString() } });
    expect(await waiting()).toHaveLength(0);
    await down(site.id);
    expect(await waiting()).toHaveLength(1);
  });

  it("during the quiet hours only critical news arrives, the rest comes in one message after", async () => {
    const d = await device(owner);
    await db.insert(notificationRules).values({ workspaceId: id(), category: "speed", targets: [{ type: "owners" }], channels: ["push"] });
    const hour = (h: number) => `${String((new Date().getUTCHours() + h + 24) % 24).padStart(2, "0")}:00`;
    await db.execute(`update workspaces set timezone = 'UTC' where id = '${id()}'`);
    owner = await reload(owner);
    await saveQuietHours(owner, hour(-1), hour(2));
    await down(site.id);
    await slow(site.id);
    await slow(site.id);
    const s = service();
    await s.run();
    expect(s.got.map((g) => g.news.severity)).toEqual(["critical"]);
    await db.update(notifications).set({ heldUntil: new Date(0), nextAttemptAt: new Date(0) }).where(and(eq(notifications.recipient, d.id), eq(notifications.status, "pending")));
    await s.run();
    expect(s.got).toHaveLength(2);
    expect(s.got[1]!.news).toMatchObject({ title: "2 updates from the quiet hours", url: "/notifications" });
  });

  it("a device that is gone leaves the list, and nobody is warned about it", async () => {
    for (const status of [404, 410]) {
      const d = await device(owner);
      await down(site.id);
      const s = service(status);
      await s.run();
      expect(s.got).toHaveLength(1);
      expect(await db.$count(pushSubscriptions, eq(pushSubscriptions.id, d.id))).toBe(0);
    }
    expect((await waiting()).map((n) => [n.status, n.attempts])).toEqual([["failed", 1], ["failed", 1]]);
    expect(await db.$count(events, and(eq(events.workspaceId, id()), eq(events.type, "delivery.failing")))).toBe(0);
  });

  it("tries again when the push service has trouble, and says on the device what is wrong", async () => {
    const d = await device(owner);
    await down(site.id);
    await service(503).run();
    expect(await waiting()).toMatchObject([{ status: "pending", attempts: 1 }]);
    expect((await listDevices(owner)).devices).toMatchObject([{ lastError: "The push service answered 503." }]);
    // Never the address, which would let anyone write to the device.
    const all = JSON.stringify([await db.select().from(deliveryLog).where(eq(deliveryLog.workspaceId, id())), await recentNotifications(owner), await waiting()]);
    expect(all).not.toContain(d.endpoint);
    expect(all).toContain(`Chrome on Windows of ${owner.email}`);
  });

  it("with new keys, a device has to be turned on again", async () => {
    const d = await device(owner);
    await generatePushKeys(owner, {}, yes);
    const s = service();
    expect(await message(sendTestPush(owner, d.id, s.send))).toContain("The keys changed");
    expect(s.got).toHaveLength(0);
    expect((await listDevices(owner)).devices).toMatchObject([{ outdated: true }]);
    await device(owner, d.endpoint);
    await sendTestPush(owner, d.id, s.send);
    expect(s.got[0]!.news).toMatchObject({ test: true, title: "Push works" });
  });

  it("nothing for someone who was disabled or may not see it any more", async () => {
    const dev = await ws.add("developer");
    await db.insert(notificationRules).values({ workspaceId: id(), category: "uptime", targets: [{ type: "user", id: dev.user.id }], channels: ["push"] });
    await db.update(notificationRules).set({ enabled: false }).where(and(eq(notificationRules.workspaceId, id()), eq(notificationRules.key, "uptime.push")));
    await device(dev.ctx);
    await down(site.id);
    expect(await waiting()).toHaveLength(1);
    await db.update(workspaceMembers).set({ status: "disabled" }).where(eq(workspaceMembers.id, dev.member.id));
    const s = service();
    await s.run();
    expect(s.got).toHaveLength(0);
  });

  it("an assigned ticket and a mention arrive, without what was written", async () => {
    const dev = (await ws.add("developer")).ctx;
    await db.update(users).set({ name: "Rahma Test" }).where(eq(users.id, dev.id));
    await device(dev);
    const s = service();
    await createTicket(owner, { title: "Fix the header", description: "Password: fake-pass-123", siteId: site.id, type: "technical", priority: "normal", assigneeId: dev.id } as never);
    await s.run();
    expect(s.got).toHaveLength(1);
    expect(s.got[0]!.news).toMatchObject({ category: "tickets", title: expect.stringContaining("Fix the header"), url: expect.stringMatching(/^\/tickets\//), tag: expect.stringMatching(/^ticket:/) });

    const said = await sendMessage(owner, null, { body: "@Rahma Test the password: fake-pass-456" });
    expect(await waiting()).toHaveLength(2);
    await db.update(notifications).set({ nextAttemptAt: new Date(0) }).where(eq(notifications.workspaceId, id()));
    await s.run();
    expect(s.got.at(-1)!.news).toMatchObject({ category: "chat", title: expect.stringMatching(/mentioned you$/), body: "In General", url: `/chat/general?m=${said.seq}` });
    expect(s.got.map((g) => g.text).join()).not.toContain("fake-pass");
    // Someone who has the channel open doesn't get it on the phone too.
    const next = await sendMessage(owner, null, { body: "@Rahma Test again" });
    await markChannelRead(dev, null, next.seq);
    expect((await waiting()).filter((n) => n.status === "pending")).toHaveLength(0);
  });

  it("a title with a password in it is not shown on a locked screen", async () => {
    const dev = (await ws.add("developer")).ctx;
    await device(dev);
    const s = service();
    await createTicket(owner, { title: "Login password: fake-pass-789", description: "", siteId: site.id, type: "technical", priority: "normal", assigneeId: dev.id } as never);
    await s.run();
    expect(s.got).toHaveLength(1);
    expect(s.got[0]!.text).not.toContain("fake-pass");
  });
});

it("the answers of a push service", () => {
  expect([404, 410, 401, 403, 429, 500, 400, 413, undefined].map((s) => pushProblem(s).kind)).toEqual(["gone", "gone", "stop", "stop", "again", "again", "stop", "stop", "again"]);
});

describe("live", () => {
  beforeAll(async () => {
    listen(() => {});
    await listening();
  });
  afterAll(stopListening);
  const sources: LiveSources = { isTeam: () => false, cursor: async () => 0, changes: async (_, cursor) => ({ cursor, events: [], reset: false }), unread: async () => ({}), about: (_, s) => (s.t === "inbox" ? { event: "inbox", data: {} } : null) };
  /** An open tab: how often it heard that something is new. */
  function tab(user: CurrentUser) {
    const abort = new AbortController();
    const reader = liveStream({ load: () => loadCurrentUser(user.id), first: user, after: null, sources, signal: abort.signal }).getReader();
    let text = "";
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        text += new TextDecoder().decode(value);
      }
    })();
    const heard = () => text.split("event: inbox").length - 1;
    return { heard, open: () => vi.waitFor(() => expect(text).toContain("event: hello")), close: () => abort.abort() };
  }

  it("news reaches every open tab of a person, and “I'm on it” stops the alarm for everyone", async () => {
    const second = (await ws.add("owner")).ctx;
    const stranger = (await ws.add("designer")).ctx;
    const site = await addSite(owner, `${unique("s")}.example.com`);
    owner = await reload(owner);
    const tabs = [tab(owner), tab(owner), tab(second)], other = tab(stranger);
    await Promise.all([...tabs, other].map((t) => t.open()));
    await down(site.id);
    await vi.waitFor(() => expect(tabs.map((t) => t.heard())).toEqual([1, 1, 1]));
    for (const u of [owner, second]) expect(await getInbox(u)).toMatchObject({ unread: 1, alarms: [{ category: "uptime" }], items: [{ over: false, ack: expect.any(String) }] });

    const { items } = await getInbox(second);
    await ackEvent(second, items[0]!.ack!);
    await vi.waitFor(() => expect(tabs.map((t) => t.heard())).toEqual([2, 2, 2]));
    // Still unread for the first one, but it doesn't ring any more.
    expect(await getInbox(owner)).toMatchObject({ unread: 1, alarms: [], items: [{ over: true, ack: null }] });
    expect(other.heard()).toBe(0);
    [...tabs, other].forEach((t) => t.close());
  });

  it("the alarm stops for one person when they open it, and for all when the site is back", async () => {
    const second = (await ws.add("owner")).ctx;
    const site = await addSite(owner, `${unique("s")}.example.com`);
    owner = await reload(owner);
    const tabs = [tab(owner), tab(second)];
    await Promise.all(tabs.map((t) => t.open()));
    await down(site.id);
    await vi.waitFor(() => expect(tabs.map((t) => t.heard())).toEqual([1, 1]));
    await markRead(owner, { id: (await getInbox(owner)).items[0]!.id });
    await vi.waitFor(() => expect(tabs.map((t) => t.heard())).toEqual([2, 1]));
    expect((await getInbox(owner)).alarms).toEqual([]);
    expect((await getInbox(second)).alarms).toHaveLength(1);
    await closeEvents(db, { workspaceId: id(), module: "monitoring", types: ["monitoring.site_down"], siteId: site.id });
    await vi.waitFor(() => expect(tabs.map((t) => t.heard())).toEqual([3, 2]));
    expect((await getInbox(second)).alarms).toEqual([]);
    tabs.forEach((t) => t.close());
  });
});
