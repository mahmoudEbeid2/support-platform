import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { UserError } from "@/core/errors";

/**
 * What must never be readable in the database: AES-256-GCM, with the key only in
 * the environment. Columns that hold it end in `_enc`, so the rotation finds them.
 */

export const NOT_SET_UP = "The vault isn't set up: VAULT_KEY is missing on the server.";

/** Base64 of 32 bytes. Never says what was wrong with the value itself. */
export function parseKey(value: string | undefined, name = "VAULT_KEY"): Buffer {
  if (!value?.trim()) throw new UserError(name === "VAULT_KEY" ? NOT_SET_UP : `${name} is missing.`);
  const key = Buffer.from(value.trim(), "base64");
  if (key.length !== 32) throw new UserError(`${name} must be 32 bytes in base64. Make one with: npm run vault:keygen`);
  return key;
}

/** Null: ready. Otherwise what is wrong, for the page. */
export function vaultProblem(): string | null {
  try {
    parseKey(process.env.VAULT_KEY);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Where a value lives. It is part of the seal, so a value copied to another row or column can't be opened there. */
export interface Place {
  table: string;
  column: string;
  id: string;
}
const seal = (p: Place) => Buffer.from(`${p.table}.${p.column}:${p.id}`);

/** Says which key closed a value, without telling anything about the key. */
export const keyId = (key: Buffer) => createHash("sha256").update("vault-key-id:").update(key).digest("hex").slice(0, 8);

const VERSION = "v1";

export function encrypt(text: string, place: Place, key = parseKey(process.env.VAULT_KEY)): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(seal(place));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return [VERSION, keyId(key), iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}

export function decrypt(stored: string, place: Place, key = parseKey(process.env.VAULT_KEY)): string {
  const [version, id, iv, tag, data] = stored.split(".");
  if (version !== VERSION || !id || !iv || !tag || data === undefined) throw new UserError("This was saved in a way we can't read.");
  if (id !== keyId(key)) throw new UserError("This was saved with another VAULT_KEY.");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"), { authTagLength: 16 }).setAAD(seal(place)).setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    // The original error could quote the input.
    throw new UserError("This was changed outside the app, so it can't be opened.");
  }
}
