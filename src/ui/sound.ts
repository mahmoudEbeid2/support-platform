"use client";

import { useSyncExternalStore } from "react";
import { isQuiet, mayPlay, readSound, SOUND_DEFAULTS, type Level, type QuietHours, type SoundSettings } from "./sound-rules";

/** Our own sounds, made in the browser. No files, so nobody else's either. */

/** `at` and `for` in seconds, `loud` from 0 to 1. */
interface Note { hz: number; at: number; for: number; loud: number; wave: OscillatorType }
const alarm = (at: number): Note[] => [
  { hz: 932, at, for: 0.16, loud: 0.5, wave: "square" }, { hz: 1865, at, for: 0.16, loud: 0.18, wave: "sine" },
  { hz: 698, at: at + 0.18, for: 0.2, loud: 0.5, wave: "square" }, { hz: 1397, at: at + 0.18, for: 0.2, loud: 0.18, wave: "sine" },
];
const SOUNDS: Record<Level | "tick", Note[]> = {
  /** Two tones, three times. */
  critical: [...alarm(0), ...alarm(0.5), ...alarm(1)],
  /** One chime with an overtone. */
  warning: [{ hz: 587, at: 0, for: 0.9, loud: 0.42, wave: "sine" }, { hz: 880, at: 0.02, for: 0.7, loud: 0.2, wave: "sine" }, { hz: 1761, at: 0.02, for: 0.3, loud: 0.07, wave: "sine" }],
  info: [{ hz: 784, at: 0, for: 0.12, loud: 0.16, wave: "sine" }, { hz: 1047, at: 0.09, for: 0.2, loud: 0.16, wave: "sine" }],
  tick: [{ hz: 1500, at: 0, for: 0.035, loud: 0.07, wave: "triangle" }],
};
export type Sound = keyof typeof SOUNDS;

/* ---------- The settings of this browser ---------- */

const KEY = "support:sound";
const watchers = new Set<() => void>();
const tellWatchers = () => watchers.forEach((w) => w());
let text: string | null | undefined;
let settings = SOUND_DEFAULTS;
function current() {
  let now: string | null = null;
  try {
    now = localStorage.getItem(KEY);
  } catch { /* Private windows can say no. */ }
  if (now !== text) [text, settings] = [now, readSound(now)];
  return settings;
}
export function saveSound(change: Partial<SoundSettings>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...current(), ...change }));
  } catch { /* Then it only holds until the page is closed. */ }
  if (change.on) void unlock();
  tellWatchers();
}
function watch(changed: () => void) {
  // The other tabs hear about it from the browser.
  const other = (e: StorageEvent) => e.key === KEY && changed();
  watchers.add(changed);
  window.addEventListener("storage", other);
  return () => {
    watchers.delete(changed);
    window.removeEventListener("storage", other);
  };
}
/** Null on the server and in the first render. */
export const useSound = (): SoundSettings | null => useSyncExternalStore(watch, current, () => null);

let quiet: QuietHours = { from: "", to: "", timezone: "UTC" };
export const setQuietHours = (q: QuietHours) => void (quiet = q);
export const quietNow = () => isQuiet(quiet);

/* ---------- Playing ---------- */

let ctx: AudioContext | null = null;
const audioWatchers = new Set<() => void>();
export const audioReady = () => ctx?.state === "running";
/** Tells when the browser starts or stops letting us play. */
export function watchAudio(changed: () => void) {
  audioWatchers.add(changed);
  return () => void audioWatchers.delete(changed);
}

/** Browsers only allow sound after a click or a key. True when it can play now. */
export async function unlock() {
  if (typeof AudioContext === "undefined") return false;
  if (!ctx) {
    ctx = new AudioContext();
    ctx.onstatechange = () => audioWatchers.forEach((w) => w());
  }
  // Without a click it waits for one, and the sound would come far too late.
  if (ctx.state !== "running") await Promise.race([ctx.resume().catch(() => undefined), new Promise((r) => setTimeout(r, 400))]);
  return audioReady();
}

/** Whatever the settings say, except how loud. */
export async function play(sound: Sound) {
  if (!(await unlock()) || !ctx) return false;
  const out = ctx.createGain();
  // Ears hear the steps even like this.
  out.gain.value = (current().volume / 100) ** 2;
  out.connect(ctx.destination);
  const start = ctx.currentTime + 0.02;
  let left = SOUNDS[sound].length;
  for (const n of SOUNDS[sound]) {
    const [tone, shape] = [ctx.createOscillator(), ctx.createGain()];
    tone.type = n.wave;
    tone.frequency.value = n.hz;
    // A soft start and end, or it clicks.
    shape.gain.setValueAtTime(0.0001, start + n.at);
    shape.gain.exponentialRampToValueAtTime(n.loud, start + n.at + 0.012);
    shape.gain.exponentialRampToValueAtTime(0.0001, start + n.at + n.for);
    tone.connect(shape).connect(out);
    tone.start(start + n.at);
    tone.stop(start + n.at + n.for + 0.02);
    tone.onended = () => --left || out.disconnect();
  }
  // Said on the page too, so it can be checked without ears.
  window.dispatchEvent(new CustomEvent("support:sound", { detail: sound }));
  return true;
}

/** For a message in the channel that is open. */
export const tick = () => {
  if (mayPlay(current(), { level: "tick", category: "chat" }, quietNow())) void play("tick");
};
