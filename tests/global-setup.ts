import { execFileSync } from "node:child_process";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { dbUrl, SEED_DB, TEMPLATE, workerDb, WORKERS } from "./db-url";

// Recreates the test databases on every run. Never point it at real data.
export default async function setup() {
  if (!TEMPLATE.endsWith("_test")) throw new Error(`Refusing to reset "${TEMPLATE}": the name must end with _test`);
  // Pages are read in a thread, which needs its file. See src/core/html/page-thread.ts
  execFileSync(process.execPath, ["scripts/build-node.mjs", "html-thread"], { stdio: "inherit" });
  const admin = new Client({ connectionString: dbUrl("postgres") });
  await admin.connect();
  const recreate = async (name: string, options = "") => {
    await admin.query(`drop database if exists "${name}" with (force)`);
    await admin.query(`create database "${name}" ${options}`);
  };
  await recreate(TEMPLATE);
  const client = new Client({ connectionString: dbUrl(TEMPLATE) });
  await client.connect();
  await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
  await client.end();
  for (let n = 1; n <= WORKERS; n++) await recreate(workerDb(n), `template "${TEMPLATE}"`);
  await recreate(SEED_DB, `template "${TEMPLATE}"`);
  await admin.end();
}
