import { tmpdir } from "node:os";
import { join } from "node:path";
import { dbUrl, workerDb } from "./db-url";

process.env.DATABASE_URL = dbUrl(workerDb(process.env.VITEST_POOL_ID ?? 1));
process.env.AUTH_URL = "https://support.test";
// Not real: under test, emails go to `testOutbox`. A test can take them away.
process.env.RESEND_API_KEY = "none";
process.env.EMAIL_FROM = "support@support.test";
// Obviously not real: thirty-two times the same byte.
process.env.VAULT_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.AUTH_SECRET = "not-a-real-secret";
process.env.UPLOADS_DIR = join(tmpdir(), "support-test-uploads", process.env.VITEST_POOL_ID ?? "1");
