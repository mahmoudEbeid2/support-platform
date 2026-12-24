import type { LoginTries } from "./rate-limit";

const count = (n: number, word: string) => `${n} ${n === 1 ? word : word === "try" ? "tries" : `${word}s`}`;

/** The same words for an unknown email and for a wrong password, so nobody can find accounts with it. */
export function loginMessage({ left, lockedUntil, windowMinutes }: LoginTries, now = new Date()) {
  if (lockedUntil) return `Too many tries. You can try again in ${count(Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 60_000)), "minute")}.`;
  return `Wrong email or password. ${count(left, "try")} left before a ${windowMinutes}-minute pause.`;
}
