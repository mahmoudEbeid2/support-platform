import { parseArgs } from "node:util";
import { pool } from "@/core/db/client";
import { resetTwoFactorByEmail } from "@/core/two-factor/service";

// For an Owner who lost their phone and their backup codes. Whoever may run this could change the database anyway.
const { values } = parseArgs({ options: { email: { type: "string" } } });
try {
  if (!values.email) throw new Error("Usage: npm run 2fa:reset -- --email you@example.com");
  await resetTwoFactorByEmail(values.email);
  console.log("Done. They are signed out, and set up 2FA again after the next sign-in.");
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
