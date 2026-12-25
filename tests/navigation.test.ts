import { describe, expect, it } from "vitest";
import { safeNext } from "@/core/auth/safe-next";
import { navFor } from "@/core/permissions/nav";
import { setupWorkspace } from "./helpers";

describe("safeNext", () => {
  it.each(["/", "/sites", "/sites?status=paused", "/admin/roles/1"])("keeps %s", (p) => expect(safeNext(p)).toBe(p));
  it.each([
    "//evil.com", "/\\evil.com", "https://evil.com", "javascript:alert(1)", "evil.com", "", undefined, ["/a"], "/\t/evil.com", "/\n/evil.com",
  ])("refuses %j", (p) => expect(safeNext(p)).toBe("/"));
});

describe("navFor", () => {
  it("shows each role only what it can open", async () => {
    const ws = await setupWorkspace();
    const hrefs = async (key: Parameters<typeof ws.add>[0]) => {
      const { main, admin } = navFor((await ws.add(key)).ctx);
      return [...main, ...admin].map((i) => i.href);
    };
    expect(await hrefs("client")).toEqual(["/dashboard", "/sites", "/renewals"]);
    expect(await hrefs("designer")).toEqual(["/dashboard", "/sites", "/tickets", "/chat", "/renewals", "/accounts", "/links", "/clients"]);
    expect(await hrefs("developer")).toEqual(["/dashboard", "/sites", "/tickets", "/chat", "/renewals", "/accounts", "/links", "/clients", "/admin/jobs"]);
    expect(await hrefs("owner")).toHaveLength(13);
  });
});
