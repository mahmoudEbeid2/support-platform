import { TOTP_ALGORITHMS, type TotpAlgorithm } from "./constants";

/** Safe for the browser, and only used there: a picture or a link never reaches the server as it is. */

export interface TotpEntry {
  issuer: string;
  label: string;
  /** Base32, without spaces. */
  secret: string;
  algorithm: TotpAlgorithm;
  digits: number;
  period: number;
}
export interface TotpRead {
  entries: TotpEntry[];
  /** What we can't use, by name: codes that count instead of following the clock. */
  skipped: string[];
  /** An export that is spread over several pictures. */
  part?: { index: number; of: number; batch: number };
}

export const cleanSecret = (text: string) => text.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
export const isSecret = (secret: string) => /^[A-Z2-7]{8,512}$/.test(secret);

/** "GitHub:omar" is an issuer and a name. */
function splitLabel(text: string, issuer: string) {
  const at = text.indexOf(":");
  return at < 0 ? { issuer, label: text.trim() } : { issuer: issuer || text.slice(0, at).trim(), label: text.slice(at + 1).trim() };
}

/** From a QR code or typed: `otpauth://`, a Google Authenticator export, or only the key. Throws with words for people. */
export function readTotp(text: string): TotpRead {
  const raw = text.trim();
  if (/^otpauth-migration:/i.test(raw)) return readExport(raw);
  if (/^otpauth:/i.test(raw)) return readUri(raw);
  const secret = cleanSecret(raw);
  if (!isSecret(secret)) throw new Error(/^[a-z]+:/i.test(raw) ? "That QR code is for something else, not for 2FA." : "That isn't a setup key. It has only letters and the digits 2 to 7.");
  return { entries: [{ issuer: "", label: "", secret, algorithm: "sha1", digits: 6, period: 30 }], skipped: [] };
}

function readUri(raw: string): TotpRead {
  // Browsers disagree about the host of unknown schemes, so it is read by hand.
  const m = /^otpauth:\/\/([^/?#]+)\/([^?#]*)\?([^#]*)/i.exec(raw);
  if (!m) throw new Error("That 2FA link isn't complete.");
  const q = new URLSearchParams(m[3]);
  let name = m[2]!;
  try {
    name = decodeURIComponent(name);
  } catch { /* It stays as it is. */ }
  const { issuer, label } = splitLabel(name, q.get("issuer")?.trim() ?? "");
  if (m[1]!.toLowerCase() !== "totp") return { entries: [], skipped: [issuer || label || "One code"] };
  const secret = cleanSecret(q.get("secret") ?? "");
  if (!isSecret(secret)) throw new Error("There is no usable key in that 2FA link.");
  const algorithm = (q.get("algorithm") ?? "sha1").toLowerCase().replace("-", "") as TotpAlgorithm;
  const [digits, period] = [Number(q.get("digits") || 6), Number(q.get("period") || 30)];
  if (!TOTP_ALGORITHMS.includes(algorithm) || ![6, 7, 8].includes(digits) || !Number.isInteger(period) || period < 10 || period > 300) throw new Error("This kind of 2FA code isn't supported.");
  return { entries: [{ issuer, label, secret, algorithm, digits, period }], skipped: [] };
}

/* ---------- Google Authenticator: a small protobuf message in base64 ---------- */

type Value = number | Uint8Array;
const BROKEN = "That Google Authenticator export can't be read. Make a new one and try again.";

function* fieldsOf(bytes: Uint8Array): Generator<[number, Value]> {
  let at = 0;
  const varint = () => {
    // Batch ids are negative sometimes, so 10 bytes long. Only the low part matters here.
    let [value, shift] = [0, 0];
    for (;;) {
      const b = bytes[at++];
      if (b === undefined || shift > 63) throw new Error(BROKEN);
      if (shift < 53) value += (b & 127) * 2 ** shift;
      shift += 7;
      if (b < 128) return value;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    const type = tag & 7;
    if (type === 0) yield [tag >>> 3, varint()];
    else if (type === 2) {
      const length = varint();
      if (at + length > bytes.length) throw new Error(BROKEN);
      yield [tag >>> 3, bytes.subarray(at, (at += length))];
    } else throw new Error(BROKEN);
  }
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(bytes: Uint8Array) {
  let [out, bits, value] = ["", 0, 0];
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += LETTERS[(value >>> bits) & 31];
      value &= (1 << bits) - 1;
    }
  }
  return bits ? out + LETTERS[(value << (5 - bits)) & 31] : out;
}

function readExport(raw: string): TotpRead {
  // A "+" that wasn't encoded comes out as a space.
  const data = new URLSearchParams(raw.slice(raw.indexOf("?") + 1)).get("data")?.replace(/ /g, "+");
  if (!data) throw new Error(BROKEN);
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(data.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  } catch {
    throw new Error(BROKEN);
  }
  const text = (v: Value) => (typeof v === "number" ? "" : new TextDecoder().decode(v));
  const out: TotpRead = { entries: [], skipped: [] };
  const [size, part] = [{ n: 1 }, { index: 0, batch: 0 }];
  for (const [field, value] of fieldsOf(bytes)) {
    if (field === 3) size.n = Number(value);
    if (field === 4) part.index = Number(value);
    if (field === 5) part.batch = Number(value);
    if (field !== 1 || typeof value === "number") continue;
    const e = { secret: new Uint8Array(), name: "", issuer: "", algorithm: 1, digits: 1, type: 2 };
    for (const [f, v] of fieldsOf(value)) {
      if (f === 1 && typeof v !== "number") e.secret = new Uint8Array(v);
      else if (f === 2) e.name = text(v);
      else if (f === 3) e.issuer = text(v);
      else if (f === 4) e.algorithm = Number(v);
      else if (f === 5) e.digits = Number(v);
      else if (f === 6) e.type = Number(v);
    }
    const name = splitLabel(e.name, e.issuer.trim());
    const secret = base32(e.secret);
    // 0 is "not said": the usual.
    const algorithm = TOTP_ALGORITHMS[(e.algorithm || 1) - 1];
    if (e.type === 1 || !algorithm || !isSecret(secret)) out.skipped.push(name.issuer || name.label || "One code");
    else out.entries.push({ ...name, secret, algorithm, digits: e.digits === 2 ? 8 : 6, period: 30 });
  }
  if (!out.entries.length && !out.skipped.length) throw new Error(BROKEN);
  return size.n > 1 ? { ...out, part: { index: part.index + 1, of: size.n, batch: part.batch } } : out;
}

/** The account an entry belongs to: the same company, and with several the same username. Null when it isn't clear. */
export function matchEntry<A extends { id: string; name: string; provider: string; username: string }>(entry: Pick<TotpEntry, "issuer" | "label">, accounts: A[], same: (a: string, b: string) => boolean): A | null {
  const user = entry.label.toLowerCase();
  const there = entry.issuer ? accounts.filter((a) => (a.provider && same(a.provider, entry.issuer)) || same(a.name, entry.issuer)) : [];
  const mine = there.filter((a) => user && a.username.toLowerCase() === user);
  if (mine.length === 1) return mine[0]!;
  // The only one there, unless its username says that it is another one.
  if (there.length === 1 && (!there[0]!.username || !user)) return there[0]!;
  return null;
}
