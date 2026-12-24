import { pool } from "@/core/db/client";
import { parseKey } from "@/core/secrets/crypto";
import { rotateSecrets } from "@/core/secrets/rotate";

// Changes the key of the vault. VAULT_KEY is the one in use, VAULT_KEY_NEW the next one. Never prints a key or a secret.
try {
  const [from, to] = [parseKey(process.env.VAULT_KEY), parseKey(process.env.VAULT_KEY_NEW, "VAULT_KEY_NEW")];
  if (from.equals(to)) throw new Error("VAULT_KEY_NEW is the same key.");
  for (const { place, changed } of await rotateSecrets(from, to)) console.log(`${place}: ${changed} changed`);
  console.log("Done. Now put the new key in VAULT_KEY, empty VAULT_KEY_NEW, and start the app again.");
} catch (err) {
  console.error(`Nothing was changed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
