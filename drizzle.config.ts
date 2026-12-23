import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  casing: "snake_case",
  schema: ["./src/core/*/schema.ts", "./src/modules/*/schema.ts"],
  out: "./drizzle",
});
