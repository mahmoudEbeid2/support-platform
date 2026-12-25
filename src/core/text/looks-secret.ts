// Pure: the browser uses it too.

const WORDS = "password|passwd|pass ?word|pwd|passcode|passphrase|parola|şifre|sifre|كلمة ?(?:المرور|السر)|كلمه ?(?:المرور|السر)|باسورد|باسوورد|الباسورد";
const SAID = new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${WORDS})\\s*(?:is\\s*)?[:=：]\\s*(\\S+)`, "giu");
/** "Password: Use the email account's password" says nothing secret. Neither do dots. */
const HARMLESS = /^(?:use|see|the|your|same|as|in|ask|[•*.…_-]+)$/i;

/** Whether a text looks like it has a password or a key in it. */
export function looksSecret(text: string) {
  if (/otpauth(?:-migration)?:\/\//i.test(text) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return true;
  return [...text.matchAll(SAID)].some((m) => !HARMLESS.test(m[1]!));
}
