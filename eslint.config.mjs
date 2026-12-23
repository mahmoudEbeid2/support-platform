import next from "eslint-config-next/core-web-vitals";
import ts from "eslint-config-next/typescript";

const ban = (group, message) => ({
  "no-restricted-imports": ["error", { patterns: [{ group, message }] }],
});

export default [
  { ignores: [".next/**", "dist/**", "node_modules/**", "next-env.d.ts"] },
  ...next,
  ...ts,
  {
    files: ["src/core/**"],
    rules: ban(["@/modules/*", "**/modules/monitoring/*"], "Core must not import from a module. Use @/registry."),
  },
  // One block per module: it may import core and itself, never another module.
  {
    files: ["src/modules/monitoring/**"],
    rules: ban(["@/modules/*", "!@/modules/monitoring"], "Modules talk through core services and events only."),
  },
];
