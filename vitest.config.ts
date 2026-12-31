import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { WORKERS } from "./tests/db-url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    globalSetup: "./tests/global-setup.ts",
    setupFiles: "./tests/setup.ts",
    // It imports "next/server" without the extension, which only a bundler finds.
    server: { deps: { inline: ["next-auth"] } },
    testTimeout: 20_000,
    maxWorkers: WORKERS,
  },
});
