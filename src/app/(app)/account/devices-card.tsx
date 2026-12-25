"use client";

import { BellRing, Pencil, Smartphone } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { addDeviceAction, removeDeviceAction, renameDeviceAction, testDeviceAction } from "@/core/push/actions";
import type { Device } from "@/core/push/devices";
import { ActionButton, FormDialog } from "@/ui/form";
import { RelativeTime } from "@/ui/health";
import { Badge, Button, Card, Field, Input, Notice } from "@/ui/kit";
import { toast } from "@/ui/toast";

/** What this browser can do. `mark` says which device of the list it is. */
type Here = { kind: "ready"; mark: string | null } | { kind: "denied" | "unsupported" | "insecure" | "iphone" };

const isIos = () => /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const installed = () => matchMedia("(display-mode: standalone)").matches;

async function markOf(endpoint: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}
const bytesOf = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const sameKey = (a: ArrayBuffer | null, key: string) => !!a && new Uint8Array(a).join() === bytesOf(key).join();

async function look(serverKey: string | null): Promise<Here> {
  if (isIos() && !installed()) return { kind: "iphone" };
  if (!window.isSecureContext) return { kind: "insecure" };
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return { kind: "unsupported" };
  if (Notification.permission === "denied") return { kind: "denied" };
  const sub = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  return { kind: "ready", mark: sub && serverKey && sameKey(sub.options.applicationServerKey, serverKey) ? await markOf(sub.endpoint) : null };
}

async function subscribe(serverKey: string) {
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  const worker = await navigator.serviceWorker.ready;
  const old = await worker.pushManager.getSubscription();
  // Always a new address. A browser holds on to its first key, and to an address that the push service gave up long ago.
  await old?.unsubscribe();
  return { sub: await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(serverKey) }), old: old?.endpoint };
}

const Steps = () => (
  <div className="rounded-control border border-line-strong bg-surface-2 p-3">
    <p className="type-label">On an iPhone or iPad, add the app to your home screen first</p>
    <ol className="mt-1 list-decimal space-y-1 ps-5 text-fg-2">
      <li>Tap Share, then “Add to Home Screen”.</li>
      <li>Open Support from the home screen, and sign in there.</li>
      <li>Come back to this page and turn on push notifications.</li>
    </ol>
  </div>
);

export function DevicesCard({ serverKey, devices, mayAsk }: { serverKey: string | null; devices: Device[]; mayAsk: boolean }) {
  const [here, setHere] = useState<Here | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    let old = false;
    look(serverKey).catch((): Here => ({ kind: "unsupported" })).then((h) => !old && setHere(h));
    return () => void (old = true);
  }, [serverKey]);
  const mark = here?.kind === "ready" ? here.mark : null;
  const on = devices.some((d) => d.mark === mark && !d.outdated);

  const turnOn = () => start(async () => {
    // The browser asks the person itself.
    if ((await Notification.requestPermission()) !== "granted") return setHere(await look(serverKey));
    const { sub, old } = (await subscribe(serverKey!).catch(() => null)) ?? {};
    const keys = sub?.toJSON().keys;
    if (!sub || !keys?.p256dh || !keys.auth) return void toast.error("This browser couldn't turn on push notifications. Some browsers block them in their settings or in private windows.");
    const done = await addDeviceAction({ endpoint: sub.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, old }, navigator.maxTouchPoints > 1);
    if (done?.error) return void toast.error(done.error);
    setHere({ kind: "ready", mark: await markOf(sub.endpoint) });
    toast.success(done?.ok);
  });
  const remove = async (d: Device) => {
    const done = await removeDeviceAction(d.id);
    if (done?.ok && d.mark === mark) {
      await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription().then((s) => s?.unsubscribe()).catch(() => undefined);
      setHere({ kind: "ready", mark: null });
    }
    return done;
  };

  return (
    <Card title={<span className="flex items-center gap-2">This device {on && <Badge tone="ok" icon={BellRing}>Push is on</Badge>}</span>} hint="Push notifications arrive on your phone or computer, also when the app is closed">
      <div className="space-y-4">
        {!serverKey ? (
          <p className="text-muted">Not set up yet. {mayAsk ? <>Make the keys under <Link href="/admin/settings/notifications#push" className="text-brand underline-offset-4 hover:underline">Settings › Notifications</Link>.</> : "An Owner can do that under Settings › Notifications."}</p>
        ) : here?.kind === "iphone" ? <Steps />
          : here?.kind === "insecure" ? <Notice tone="warn">Push notifications need a secure address, with https.</Notice>
            : here?.kind === "unsupported" ? <Notice tone="warn">This browser can&apos;t show push notifications.</Notice>
              : here?.kind === "denied" ? <Notice tone="warn" title="This browser blocks our notifications">Allow them in the settings of the browser for this site, and load the page again.</Notice>
                : here && !on && <Button variant="secondary" disabled={pending} onClick={turnOn}><BellRing /> {pending ? "Working…" : "Turn on push notifications"}</Button>}
        {devices.length > 0 && (
          <div>
            <h3 className="type-label mb-1">My devices</h3>
            <ul className="divide-y divide-line">
              {devices.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 last:pb-0">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <Smartphone size={16} aria-hidden className="mt-0.5 shrink-0 text-muted" />
                    <div className="min-w-0">
                      <p className="type-label flex flex-wrap items-center gap-1.5">
                        <span className="wrap-anywhere">{d.name}</span>
                        <FormDialog compact icon={<Pencil size={14} aria-hidden />} label={`Rename ${d.name}`} title="Rename this device" action={renameDeviceAction.bind(null, d.id)} submit="Save">
                          <Field label="Name"><Input name="name" required maxLength={60} defaultValue={d.name} autoFocus /></Field>
                        </FormDialog>
                        {d.mark === mark && <Badge>This device</Badge>}
                      </p>
                      <p className="type-hint text-hint">{d.lastUsedAt ? <>Last notification: <RelativeTime date={d.lastUsedAt} exact="" /></> : "No notification yet"}</p>
                      {(d.outdated || d.lastError) && <p className="type-hint wrap-anywhere text-warn-text">{d.outdated ? "The keys changed. Turn push on again on this device." : d.lastError}</p>}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <ActionButton action={testDeviceAction.bind(null, d.id)}>Send test</ActionButton>
                    <ActionButton variant="danger" action={() => remove(d)} title={`Remove ${d.name}?`} confirm="It gets no more push notifications. You can turn them on again there.">Remove</ActionButton>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}
