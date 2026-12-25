// Pure data: the browser uses it too.

/** A channel is a site, or null for General. This is how it is written in an address. */
export const GENERAL = "general";
export const channelKey = (siteId: string | null) => siteId ?? GENERAL;

export const REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "✅", "🙏", "🔥"] as const;
export type Reaction = (typeof REACTIONS)[number];

export const MAX_MESSAGE = 8000;
/** Messages that are loaded at once. */
export const PAGE = 50;
/** Someone who is mentioned gets an email when they didn't read it by then. */
export const EMAIL_AFTER_MINUTES = 15;

export const messagePath = (siteId: string | null, seq?: number) => {
  const at = seq === undefined ? "" : `m=${seq}`;
  return siteId ? `/sites/${siteId}/chat${at && `?${at}`}` : `/chat${at && `?${at}`}`;
};

const WORDS = "password|passwd|pass ?word|pwd|passcode|passphrase|parola|şifre|sifre|كلمة ?(?:المرور|السر)|كلمه ?(?:المرور|السر)|باسورد|باسوورد|الباسورد";
const SAID = new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${WORDS})\\s*(?:is\\s*)?[:=：]\\s*(\\S+)`, "giu");
/** "Password: Use the email account's password" says nothing secret. Neither do dots. */
const HARMLESS = /^(?:use|see|the|your|same|as|in|ask|[•*.…_-]+)$/i;

/** Whether a message looks like it has a password or a key in it. */
export function looksSecret(text: string) {
  if (/otpauth(?:-migration)?:\/\//i.test(text) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return true;
  return [...text.matchAll(SAID)].some((m) => !HARMLESS.test(m[1]!));
}
