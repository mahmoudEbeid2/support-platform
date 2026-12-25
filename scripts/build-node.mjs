import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { build } from "esbuild";

// One self-contained file per entry point: the Docker image has no dev dependencies.
await build({
  entryPoints: { worker: "worker/index.ts", migrate: "scripts/migrate.ts", "create-owner": "scripts/create-owner.ts", seed: "scripts/seed.ts", "reset-2fa": "scripts/reset-2fa.ts", "vault-rotate": "scripts/vault-rotate.ts" },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  external: ["pg-native"],
  // CommonJS dependencies still call require(). Its own name: a dependency may import createRequire too.
  banner: { js: 'import { createRequire as bannerRequire } from "node:module"; const require = bannerRequire(import.meta.url);' },
});

// esbuild doesn't look at the banner, so a name used twice only shows when the file is loaded.
for (const file of readdirSync("dist").filter((f) => f.endsWith(".mjs"))) execFileSync(process.execPath, ["--check", `dist/${file}`], { stdio: "inherit" });
