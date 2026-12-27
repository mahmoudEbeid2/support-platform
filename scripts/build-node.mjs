import { execFileSync } from "node:child_process";
import { build } from "esbuild";

const all = { worker: "worker/index.ts", "html-thread": "worker/html-thread.ts", migrate: "scripts/migrate.ts", "create-owner": "scripts/create-owner.ts", seed: "scripts/seed.ts", "reset-2fa": "scripts/reset-2fa.ts", "vault-rotate": "scripts/vault-rotate.ts" };
// `node scripts/build-node.mjs html-thread` builds only that one.
const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(all);

// One self-contained file per entry point: the Docker image has no dev dependencies.
await build({
  entryPoints: Object.fromEntries(names.map((name) => [name, all[name]])),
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
for (const name of names) execFileSync(process.execPath, ["--check", `dist/${name}.mjs`], { stdio: "inherit" });
