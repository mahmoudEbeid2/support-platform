import { createServer, get } from "node:http";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { describe, expect, it } from "vitest";
import { clientIp } from "@/core/auth/ip";
import { dropForgedHeaders, trustedProxies } from "@/core/http/trusted-proxy";

type Interfaces = ReturnType<typeof networkInterfaces>;
const on = (...cidrs: string[]) => ({
  lo: [{ address: "127.0.0.1", cidr: "127.0.0.1/8", internal: true }],
  eth: cidrs.map((cidr) => ({ address: cidr.split("/")[0], cidr, internal: false })),
}) as unknown as Interfaces;
const docker = on("172.18.0.5/16", "172.20.0.3/16");

/** The address the app counts with. Without the header, Next.js fills in the one of the connection. */
function seen(peer: string, sent: Record<string, string>, setting?: string) {
  const headers = { ...sent };
  dropForgedHeaders(headers, peer, trustedProxies(setting, docker));
  return clientIp(new Headers({ "x-forwarded-for": peer, ...headers }));
}

describe("the address of a visitor", () => {
  it("is what the proxy on our network says", () => {
    expect(seen("172.18.0.2", { "x-forwarded-for": "203.0.113.7" })).toBe("203.0.113.7");
    expect(seen("::ffff:172.20.0.9", { "x-forwarded-for": "203.0.113.7" })).toBe("203.0.113.7");
    expect(seen("172.18.0.2", { "x-forwarded-for": "2001:db8::7" })).toBe("2001:db8::7");
  });
  it("is the end of the list, whatever the visitor puts before it", () => {
    expect(seen("172.18.0.2", { "x-forwarded-for": "6.6.6.6, 203.0.113.7" })).toBe("203.0.113.7");
  });
  it("is the connection itself for anyone else, whatever they send", () => {
    for (const peer of ["203.0.113.9", "172.19.0.2", "127.0.0.1", "2001:db8::9"]) expect(seen(peer, { "x-forwarded-for": "6.6.6.6" }), peer).toBe(peer);
    expect(seen("::ffff:203.0.113.9", { "x-forwarded-for": "6.6.6.6" })).toBe("203.0.113.9");
  });
  it("can be left to one proxy, also against its neighbours", () => {
    expect(seen("172.18.0.2", { "x-forwarded-for": "203.0.113.7" }, "172.18.0.2, 10.0.0.0/8")).toBe("203.0.113.7");
    expect(seen("10.1.2.3", { "x-forwarded-for": "203.0.113.7" }, "172.18.0.2, 10.0.0.0/8")).toBe("203.0.113.7");
    expect(seen("172.18.0.3", { "x-forwarded-for": "6.6.6.6" }, "172.18.0.2, 10.0.0.0/8")).toBe("172.18.0.3");
  });
  it("takes the other headers of a proxy away too, and leaves the rest", () => {
    const headers = { "x-forwarded-host": "evil.test", "x-forwarded-proto": "https", forwarded: "for=6.6.6.6", "x-real-ip": "6.6.6.6", host: "a.test" };
    dropForgedHeaders(headers, undefined, trustedProxies("", docker));
    expect(headers).toEqual({ host: "a.test" });
  });
  it("refuses a setting that isn't an address", () => {
    for (const bad of ["traefik", "172.18.0.0/33", "172.18.0.0/", "172.18.0.0/8/8", "::1/129"]) expect(() => trustedProxies(bad, docker), bad).toThrow("TRUSTED_PROXIES");
  });
  it("works before the server sees the request, as in src/instrumentation-node.ts", async () => {
    const clean = (m: unknown) => {
      const { request } = m as { request: import("node:http").IncomingMessage };
      dropForgedHeaders(request.headers, request.socket.remoteAddress, trustedProxies("", docker));
    };
    subscribe("http.server.request.start", clean);
    const server = createServer((req, res) => res.end(String(req.headers["x-forwarded-for"])));
    try {
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const body = await new Promise<string>((done) => get({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", headers: { "x-forwarded-for": "6.6.6.6" } }, (res) => res.on("data", (d) => done(String(d)))));
      expect(body).toBe("undefined");
    } finally {
      unsubscribe("http.server.request.start", clean);
      server.close();
    }
  });
});
