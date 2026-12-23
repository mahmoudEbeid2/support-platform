import { parseArgs } from "node:util";
import { pool } from "@/core/db/client";
import { seedAdmin } from "@/core/users/owner";

// The first admin, from SEED_ADMIN_* in the environment. Never prints the password.
try {
  const { values } = parseArgs({ options: { "update-password": { type: "boolean", default: false } } });
  const { email, result } = await seedAdmin(process.env, { updatePassword: values["update-password"] });
  if (result === "unchanged") console.log("This user exists already, so nothing was changed. To set the password from .env, add: -- --update-password");
  if (result === "password updated") console.log("Password updated. Open sessions were signed out.");
  console.log(`Admin ready: ${email}.`);
} catch (err) {
  // A database error lists the values of its query, the password hash too. Its cause doesn't.
  const { message, cause } = err as Error;
  console.error(`Seed failed: ${cause instanceof Error ? cause.message : message}`);
  process.exitCode = 1;
}
await pool.end();
