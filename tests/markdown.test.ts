import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown, safeHref } from "@/modules/tickets/markdown";

const text = (t: string) => ({ t: "text", text: t });

describe("inline", () => {
  it("knows the usual signs", () => {
    expect(parseInline("a **b *c*** `**d**` ~~e~~ _f_")).toEqual([
      text("a "), { t: "bold", inside: [text("b "), { t: "italic", inside: [text("c")] }] }, text(" "), { t: "code", text: "**d**" }, text(" "),
      { t: "strike", inside: [text("e")] }, text(" "), { t: "italic", inside: [text("f")] },
    ]);
    expect(parseInline("snake_case_name 2 * 3 * 4")).toEqual([text("snake_case_name 2 * 3 * 4")]);
  });
  it("links tickets, addresses and people", () => {
    const link = (href: string, label = href) => ({ t: "link", href, inside: [text(label)] });
    expect(parseInline("See #142, https://a.com/x_y_z. (https://b.com)")).toEqual([
      text("See "), { t: "ticket", number: 142 }, text(", "), link("https://a.com/x_y_z"), text(". ("), link("https://b.com"), text(")"),
    ]);
    expect(parseInline("[Uptime](/sites/1/uptime)")).toEqual([link("/sites/1/uptime", "Uptime")]);
    expect(parseInline("color #fff and a#1")).toEqual([text("color #fff and a#1")]);
    expect(parseInline("hi @rahma ali!", ["Rahma", "Rahma Ali"])).toEqual([text("hi "), { t: "mention", name: "rahma ali" }, text("!")]);
  });
  it.each(["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "//evil.com", "/\\evil.com", "vbscript:x", "java\tscript:x"])("never opens %s", (href) => {
    expect(safeHref(href)).toBeNull();
    expect(parseInline(`[x](${href})`).some((n) => n.t === "link")).toBe(false);
  });
});

it("splits a message into its parts", () => {
  expect(parseMarkdown("# Title\nOne\ntwo\n\n- a\n- b\n3. c\n> q\n```js\n<b>x</b>\n\n```\nend")).toEqual([
    { t: "heading", inside: [text("Title")] },
    { t: "p", lines: [[text("One")], [text("two")]] },
    { t: "list", ordered: false, start: 1, items: [[text("a")], [text("b")]] },
    { t: "list", ordered: true, start: 3, items: [[text("c")]] },
    { t: "quote", lines: [[text("q")]] },
    { t: "code", text: "<b>x</b>\n" },
    { t: "p", lines: [[text("end")]] },
  ]);
  // HTML is only text. React writes it as text too.
  expect(parseMarkdown("<script>alert(1)</script>")).toEqual([{ t: "p", lines: [[text("<script>alert(1)</script>")]] }]);
  expect(parseMarkdown("```\nnever closed")).toEqual([{ t: "code", text: "never closed" }]);
  expect(parseMarkdown(" \n\n")).toEqual([]);
});

it("is quick with strange text", () => {
  const start = performance.now();
  for (const s of ["*", "_", "**a", "[", "`", "~~", "> ", "- ", "#", "@", "[a](", "1. "]) parseMarkdown(s.repeat(20_000 / s.length), ["A", "a b"]);
  expect(performance.now() - start).toBeLessThan(3000);
});
