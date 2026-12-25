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
    rules: ban(["@/modules/*", "**/modules/*/*"], "Core must not import from a module. Use @/registry or @/hooks."),
  },
  // One block per module: it may import core and itself, never another module.
  ...["chat", "links", "monitoring", "tickets", "vault", "worklog"].map((name) => ({
    files: [`src/modules/${name}/**`],
    rules: ban(["@/modules/*", `!@/modules/${name}`], "Modules talk through core services, events and hooks only."),
  })),
];
