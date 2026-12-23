/** Only paths inside this app, so a crafted login link can't send people elsewhere. */
export function safeNext(raw: unknown): string {
  if (typeof raw !== "string" || !/^\/(?![/\\])/.test(raw)) return "/";
  try {
    const url = new URL(raw, "http://app.invalid");
    return url.origin === "http://app.invalid" ? url.pathname + url.search : "/";
  } catch {
    return "/";
  }
}
