import { count, eq } from "drizzle-orm";
import { parseArgs } from "node:util";
import { createAuthToken } from "@/core/auth/tokens";
import { slugify } from "@/core/clients/service";
import { db, pool } from "@/core/db/client";
import { appUrl } from "@/core/notifications/send";
import { users, workspaceMembers } from "@/core/users/schema";
import { email as emailSchema } from "@/core/validation";
import { createWorkspace, getSystemRole } from "@/core/workspaces/service";
import { workspaces } from "@/core/workspaces/schema";

// First setup. Prints a link to choose the password, so none is ever typed here.
const { values } = parseArgs({ options: { email: { type: "string" }, name: { type: "string" }, workspace: { type: "string" } } });
if (!values.email || !values.workspace) {
  console.error('Usage: npm run owner:create -- --email you@example.com --name "Your name" --workspace "Company"');
  process.exit(1);
}
const email = emailSchema.parse(values.email);

const token = await db.transaction(async (tx) => {
  const [existing] = await tx.select({ n: count() }).from(workspaces);
  if (existing!.n) throw new Error("A workspace already exists. Invite people from the app, or use the forgot password page.");
  const workspace = await createWorkspace(tx, { name: values.workspace!, slug: slugify(values.workspace!) });
  const [known] = await tx.select().from(users).where(eq(users.email, email));
  const user = known ?? (await tx.insert(users).values({ email, name: values.name ?? "" }).returning())[0]!;
  const role = await getSystemRole(tx, workspace.id, "owner");
  await tx.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: user.id, roleId: role.id });
  return createAuthToken(tx, user.id, "reset", 24 * 60);
}).catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
await pool.end();
console.log(`Owner created: ${email}\nChoose your password here (valid for 24 hours):\n${appUrl(`/reset?token=${token}`)}`);
