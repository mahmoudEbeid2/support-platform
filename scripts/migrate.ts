import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool } from "@/core/db/client";
import { createBoss } from "@/core/jobs/boss";
import { syncModules } from "@/core/workspaces/service";
import { workspaces } from "@/core/workspaces/schema";

await migrate(db, { migrationsFolder: "./drizzle" });
const boss = createBoss("migrate");
await boss.start();
await boss.stop({ graceful: false });
// New modules get their default permissions here.
for (const { id } of await db.select({ id: workspaces.id }).from(workspaces)) {
  await db.transaction((tx) => syncModules(tx, id));
}
await pool.end();
console.log("Database is up to date.");
process.exit(0);
