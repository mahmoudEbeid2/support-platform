import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DEPLOY = fileURLToPath(new URL("../deploy", import.meta.url));
// On Windows, plain `bash` can be the one of WSL.
const BASH = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const REPO = "ghcr.io/example/app";

/** Writes down every call. FAIL is the part of a command that fails, BAD the image that never gets ready. */
const DOCKER = `#!/usr/bin/env bash
echo "$*" >> calls
case "$*" in
  *"exec -T web"*) ! grep -q "\${BAD:-nothing}" docker-compose.override.yml ;;
  *"exec -T db"*) echo t ;;
  *"ps -q web"*) [ -z "\${RUNNING:-}" ] || echo some-id ;;
  "network inspect"*) [ -z "\${NO_NETWORK:-}" ] ;;
  "ps -q --filter"*) echo neighbour ;;
  "inspect -f {{index"*) echo "\${NEIGHBOUR:-other/app}" ;;
  inspect*) echo "$RUNNING" ;;
  *) [[ -z "\${FAIL:-}" || "$*" != *"$FAIL"* ]] ;;
esac
`;

/** Not real, any of them. */
const ENV = { APP_DOMAIN: "support.example.com", AUTH_URL: "https://support.example.com", AUTH_SECRET: "aa==", VAULT_KEY: "bb==", POSTGRES_PASSWORD: "cc", DATABASE_URL: "postgres://support:cc@support-db:5432/support", TRAEFIK_NETWORK: "proxy", TRAEFIK_CERTRESOLVER: "le" };
const settings = (values: Record<string, string>) => writeFileSync(join(dir, ".env"), Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(""));

// Every step starts a few programs, which is slow on Windows.
vi.setConfig({ testTimeout: 60_000 });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "deploy-"));
  cpSync(DEPLOY, join(dir, "deploy"), { recursive: true });
  mkdirSync(join(dir, "bin"));
  for (const [name, text] of [["docker", DOCKER], ["flock", "#!/bin/sh\nexit 0\n"], ["curl", '#!/bin/sh\necho "curl $*" >> calls\n[ -z "${NO_ANSWER:-}" ] || { echo no certificate >&2; exit 60; }\n']] as const) {
    writeFileSync(join(dir, "bin", name), text);
    chmodSync(join(dir, "bin", name), 0o755);
  }
  settings(ENV);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const read = (file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8") : "");
const history = () => read(".deploy/deployed").trim().split("\n").map((l) => l.split(" ")[1]);
function run(script: "deploy" | "rollback", args: string[], env: Record<string, string> = {}) {
  writeFileSync(join(dir, "calls"), "");
  const r = spawnSync(BASH, [`deploy/${script}.sh`, ...args], {
    cwd: dir, encoding: "utf8", env: { ...process.env, PATH: join(dir, "bin") + delimiter + process.env.PATH, READY_TIMEOUT: "1", PUBLIC_TIMEOUT: "0", CURL: "bin/curl", ...env },
  });
  const steps = read("calls").split("\n").flatMap((c) => ["pull", "backup deploy", "migrate.mjs", "up -d --no-build"].filter((s) => c.includes(s)));
  return { code: r.status, out: r.stdout + r.stderr, steps };
}
const deploy = (tag: string, env?: Record<string, string>) => run("deploy", [`${REPO}:${tag}`], env);

it("backs up and migrates before it starts the new version, then writes it down", () => {
  const r = deploy("one");
  expect(r.out).toContain("Done: ghcr.io/example/app:one");
  expect(r).toMatchObject({ code: 0, steps: ["pull", "backup deploy", "migrate.mjs", "up -d --no-build"] });
  expect(history()).toEqual([`${REPO}:one`]);
  expect(read("docker-compose.override.yml").match(/app:one/g)).toHaveLength(2);
});

it("goes back to the version before when the new one doesn't get ready", () => {
  deploy("one");
  const r = deploy("two", { BAD: "app:two" });
  expect(r.code).toBe(1);
  expect(r.out).toContain("ghcr.io/example/app:one is running again.");
  expect(r.out).toContain("The database was NOT restored.");
  expect(r.steps.filter((s) => s.startsWith("up"))).toHaveLength(2);
  expect(read("docker-compose.override.yml")).toContain("app:one");
  expect(history()).toEqual([`${REPO}:one`]);
});

it("goes back to an image that was built on the server, the first time", () => {
  const r = deploy("one", { BAD: "app:one", RUNNING: "support-app" });
  expect(r.code).toBe(1);
  expect(read("docker-compose.override.yml")).toContain('"support-app"');
});

it.each([["pull", ["pull"]], ["backup deploy", ["pull", "backup deploy"]], ["migrate.mjs", ["pull", "backup deploy", "migrate.mjs"]]])(
  "leaves the running version alone when this fails: %s",
  (FAIL, steps) => {
    deploy("one");
    // The image isn't on the server either.
    const docker = DOCKER.replace("  inspect*)", '  "image inspect"*) exit 1 ;;\n  inspect*)');
    writeFileSync(join(dir, "bin/docker"), docker);
    expect(deploy("two", { FAIL })).toMatchObject({ code: 1, steps });
    expect(read("docker-compose.override.yml")).toContain("app:one");
    expect(history()).toEqual([`${REPO}:one`]);
  },
);

it("rolls back by hand to a tag, with a backup and without migrations", () => {
  deploy("one");
  deploy("two");
  expect(run("rollback", [])).toMatchObject({ code: 2, out: expect.stringContaining("app:one") });
  expect(run("rollback", ["one"])).toMatchObject({ code: 0, steps: ["pull", "backup deploy", "up -d --no-build"] });
  expect(history().at(-1)).toBe(`${REPO}:one`);
});

it("stops before anything changes when a setting or the network of Traefik is missing", () => {
  settings({ ...ENV, VAULT_KEY: "", AUTH_SECRET: '""', TRAEFIK_CERTRESOLVER: "" });
  const r = deploy("one");
  expect(r).toMatchObject({ code: 1, steps: [] });
  expect(r.out).toMatch(/Not set in .*: AUTH_SECRET VAULT_KEY TRAEFIK_CERTRESOLVER\./);
  settings(ENV);
  expect(deploy("one", { NO_NETWORK: "1" })).toMatchObject({ code: 1, steps: [], out: expect.stringContaining('no Docker network "proxy"') });
  settings({ ...ENV, AUTH_URL: "http://support.example.com" });
  expect(deploy("one")).toMatchObject({ code: 1, steps: [], out: expect.stringContaining("AUTH_URL") });
  expect(read(".deploy/deploy.log")).not.toMatch(/bb==|postgres:/);
});

it("migrates in a container that Traefik doesn't see, and says when a neighbour has our name", () => {
  expect(deploy("one").out).not.toContain("WARNING");
  expect(read("calls")).toContain("run --rm --no-deps -T worker node dist/migrate.mjs");
  expect(read("calls")).toContain("https://support.example.com/api/health");
  expect(deploy("two", { NEIGHBOUR: "other/web" }).out).toContain("also has a service called web");
});

it("keeps a version that works while the certificate isn't there yet", () => {
  const r = deploy("one", { NO_ANSWER: "1" });
  expect(r).toMatchObject({ code: 0, out: expect.stringContaining("doesn't answer yet: no certificate") });
  expect(history()).toEqual([`${REPO}:one`]);
});

it("needs nothing of Traefik with our own Caddy", () => {
  settings({ ...ENV, TRAEFIK_NETWORK: "", TRAEFIK_CERTRESOLVER: "", COMPOSE_PROFILES: "standalone" });
  expect(deploy("one", { NO_NETWORK: "1" }).code).toBe(0);
  expect(read("calls")).toContain("network create support-standalone");
  expect(read("calls")).not.toContain("curl");
});

describe("the compose file", () => {
  type Service = { ports?: unknown; labels?: Record<string, string>; networks: Record<string, unknown> };
  const render = (values: Record<string, string>, ...args: string[]) => {
    cpSync(join(DEPLOY, "../docker-compose.yml"), join(dir, "docker-compose.yml"));
    settings(values);
    const r = spawnSync("docker", ["compose", ...args, "config", "--format", "json"], { cwd: dir, encoding: "utf8" });
    expect(r.stderr).toBe("");
    return JSON.parse(r.stdout) as { name: string; services: Record<string, Service>; networks: Record<string, { name: string; external?: boolean }> };
  };

  it("publishes no port behind Traefik, and only `web` is on its network", () => {
    const { name, services, networks } = render(ENV);
    expect(name).toBe("support");
    expect(Object.keys(services).sort()).toEqual(["backup", "db", "web", "worker"]);
    expect(Object.values(services).filter((s) => s.ports)).toEqual([]);
    expect(Object.entries(services).filter(([, s]) => "traefik" in s.networks || s.labels).map(([k]) => k)).toEqual(["web"]);
    expect(networks.traefik).toMatchObject({ name: "proxy", external: true });
    expect(services.web!.labels).toMatchObject({
      "traefik.enable": "true",
      "traefik.docker.network": "proxy",
      "traefik.http.routers.support.rule": "Host(`support.example.com`)",
      "traefik.http.routers.support.entrypoints": "websecure",
      "traefik.http.routers.support.tls": "true",
      "traefik.http.routers.support.tls.certresolver": "le",
      "traefik.http.services.support.loadbalancer.server.port": "3000",
    });
    expect(Object.keys(services.web!.labels!).filter((k) => k.startsWith("traefik.") && k.includes("support-http"))).toEqual([]);
  });
  it("sends http to https only when there is an entrypoint for it", () => {
    const labels = render({ ...ENV, TRAEFIK_ENTRYPOINT: "https", TRAEFIK_HTTP_ENTRYPOINT: "http" }).services.web!.labels!;
    expect(labels).toMatchObject({ "traefik.http.routers.support.entrypoints": "https", "traefik.http.routers.support-http.entrypoints": "http", "traefik.http.middlewares.support-https.redirectscheme.scheme": "https" });
  });
  it("has Caddy only in the standalone profile", () => {
    const { services, networks } = render({ ...ENV, TRAEFIK_NETWORK: "" }, "--profile", "standalone");
    expect(services.caddy!.ports).toHaveLength(3);
    expect(networks.traefik!.name).toBe("support-standalone");
  });
});

it("a dry run changes nothing", () => {
  const r = run("deploy", ["--dry-run", `${REPO}:one`]);
  expect(r).toMatchObject({ code: 0, steps: [] });
  expect(r.out).toContain("Nothing was changed.");
  expect(existsSync(join(dir, ".deploy"))).toBe(false);
  expect(existsSync(join(dir, "docker-compose.override.yml"))).toBe(false);
});

it("refuses anything that isn't an image or a tag, and settings it didn't write", () => {
  for (const bad of ["", "app", "app:one; reboot", "$(reboot):one"]) expect(run("deploy", [bad]).code, bad).toBe(1);
  deploy("one");
  for (const bad of ["one;reboot", "../x", "-x"]) expect(run("rollback", [bad]).code, bad).not.toBe(0);
  writeFileSync(join(dir, "docker-compose.override.yml"), "services: {}\n");
  expect(deploy("two")).toMatchObject({ code: 1, steps: [] });
  expect(read("docker-compose.override.yml")).toBe("services: {}\n");
});
