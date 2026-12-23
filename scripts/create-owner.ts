import { parseArgs } from "node:util";
import { createAuthToken } from "@/core/auth/tokens";
import { db, pool } from "@/core/db/client";
import { appUrl } from "@/core/notifications/send";
import { createFirstOwner } from "@/core/users/owner";
import { email as emailSchema } from "@/core/validation";

// First setup. Prints a link to choose the password, so none is ever typed here.
const { values } = parseArgs({ options: { email: { type: "string" }, name: { type: "string" }, workspace: { type: "string" } } });
if (!values.email || !values.workspace) {
  console.error('Usage: npm run owner:create -- --email you@example.com --name "Your name" --workspace "Company"');
  process.exit(1);
}
const email = emailSchema.parse(values.email);

const token = await db.transaction(async (tx) => {
  const user = await createFirstOwner(tx, { email, name: values.name ?? "", workspace: values.workspace! });
  return createAuthToken(tx, user.id, "reset", 24 * 60);
}).catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
await pool.end();
console.log(`Owner created: ${email}\nChoose your password here (valid for 24 hours):\n${appUrl(`/reset?token=${token}`)}`);
