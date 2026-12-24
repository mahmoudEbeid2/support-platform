import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ACTIONS, describeAction, describeData } from "@/app/(app)/admin/activity/words";

it("every action in the code can be said in words", () => {
  const src = new URL("../src/", import.meta.url);
  const text = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(new URL(f.replaceAll("\\", "/"), src), "utf8")).join("\n");
  const used = [...text.matchAll(/action:([^,\n]*)/g)].flatMap((m) => [...m[1]!.matchAll(/"([a-z_]+\.[a-z_]+)"/g)].map((x) => x[1]!));
  expect(used.length).toBeGreaterThan(30);
  expect(used.filter((a) => !ACTIONS[a])).toEqual([]);
});

it("the target is left out when it only repeats who did it", () => {
  expect(describeAction("auth.login")).toEqual({ text: "signed in", showsTarget: false });
  expect(describeAction("user.invite").showsTarget).toBe(true);
  expect(describeAction("other.thing").text).toBe("other.thing");
});

it("shows what changed as before and after", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  expect(describeData({ sitemapUrl: { from: null, to: "https://example.com/s.xml" }, clientId: { from: id, to: null }, role: { from: "A", to: "A" } }, { [id]: "Example client" })).toEqual([
    { label: "Sitemap url", from: "nothing", to: "https://example.com/s.xml" },
    { label: "Client", from: "Example client", to: "nothing" },
  ]);
  expect(describeData({ from: 10, to: 20 }, {})).toEqual([{ label: "Value", from: "10", to: "20" }]);
  expect(describeData({ added: ["a.b"], removed: [], count: 3 }, {})).toEqual([{ label: "Added", to: "a.b" }, { label: "Count", to: "3" }]);
  expect(describeData(null, {})).toEqual([]);
});
