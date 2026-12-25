/*
 * Only for push notifications: it shows them, and does what is pressed on them.
 * Nothing of the app is kept here, so there is never an old page.
 */
const ICON = "/icons/icon-192.png";
const BADGE = "/icons/badge-96.png";

self.addEventListener("install", () => self.skipWaiting());
// Pages that are open already count too, so a click can bring them to the news.
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

/** Only pages of this app. */
function pathOf(url) {
  try {
    const u = new URL(url, self.location.origin);
    return u.origin === self.location.origin ? u.pathname + u.search + u.hash : "/";
  } catch {
    return "/";
  }
}

function read(event) {
  try {
    return event.data.json() || {};
  } catch {
    return {};
  }
}

self.addEventListener("push", (event) => {
  const news = read(event);
  const critical = news.severity === "critical";
  const actions = [{ action: "open", title: "Open" }];
  if (news.ack) actions.push({ action: "ack", title: "I'm on it" });
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window" });
      // The page someone looks at makes its own sound. A test always does.
      const silent = !news.test && open.some((c) => c.visibilityState === "visible");
      await self.registration.showNotification(news.title || "Support", {
        body: news.body || "", icon: ICON, badge: BADGE, actions, silent,
        // The same problem takes the place of its last message, and is heard again.
        tag: news.tag || news.id || "support", renotify: !silent,
        requireInteraction: critical, ...(critical && !silent && { vibrate: [300, 120, 300, 120, 300] }),
        data: { url: pathOf(news.url), eventId: news.eventId || null },
      });
    })(),
  );
});

const tell = (eventId, what) => fetch(`/api/events/${encodeURIComponent(eventId)}/${what}`, { method: "POST", credentials: "same-origin" });

/** Goes to a tab that is open, and only opens a new one when there is none. */
async function openPage(url) {
  const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const tab = tabs.find((c) => c.focused) || tabs.find((c) => c.visibilityState === "visible") || tabs[0];
  if (tab) {
    try {
      await tab.focus();
      if (pathOf(tab.url) !== url) await tab.navigate(url);
      return;
    } catch {
      // A tab from before this worker can't be moved.
    }
  }
  await self.clients.openWindow(url);
}

self.addEventListener("notificationclick", (event) => {
  const { url, eventId } = event.notification.data || {};
  event.notification.close();
  event.waitUntil(
    (async () => {
      let heard = null;
      if (event.action === "ack" && eventId) {
        const answer = await tell(eventId, "ack").catch(() => null);
        if (answer && answer.ok) return;
        // Signed out, offline or not allowed: the page says which.
      } else if (eventId) {
        // Opened here means heard, so the alarm stops. The page opens either way.
        heard = tell(eventId, "read").catch(() => null);
      }
      await openPage(pathOf(url || "/"));
      await heard;
    })(),
  );
});

/** The browser gave this device a new address. */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription;
      const next = event.newSubscription || (old && (await self.registration.pushManager.subscribe(old.options)));
      if (!next) return;
      await fetch("/api/push/devices", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...next.toJSON(), old: old ? old.endpoint : null }),
      });
    })(),
  );
});
