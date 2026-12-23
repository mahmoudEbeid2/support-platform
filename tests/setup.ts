import { dbUrl, workerDb } from "./db-url";

process.env.DATABASE_URL = dbUrl(workerDb(process.env.VITEST_POOL_ID ?? 1));
process.env.AUTH_URL = "https://support.test";
