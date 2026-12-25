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
  // CommonJS dependencies still call require().
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
