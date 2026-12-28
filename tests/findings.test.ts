import { describe, expect, it } from "vitest";
import { emailHtml, emailText, telegramText } from "@/core/notifications/send";
import { editUrl, pageName, pagesPayload, showPages, textLink, wpObject } from "@/core/pages/findings";

const page = (classes: string, head = "") => `<html><head>${head}</head><body data-x="a>b" class="${classes}"><p>Hi</p></body></html>`;
const url = "https://shop.example.com/about";

describe("the WordPress object of a page", () => {
  it.each([
    ["home page-template page page-id-12 logged-in", { type: "post", id: 12 }],
    ["single single-post postid-345 single-format-standard", { type: "post", id: 345 }],
    ["product-template-default single single-product postid-77 woocommerce", { type: "post", id: 77 }],
    ["archive category category-news category-5", { type: "term", id: 5, taxonomy: "category" }],
    ["archive tag tag-sale tag-9", { type: "term", id: 9, taxonomy: "post_tag" }],
    ["archive tax-product_cat term-bags term-31 woocommerce", { type: "term", id: 31, taxonomy: "product_cat" }],
  ])("%s", (classes, expected) => {
    expect(wpObject(page(classes), url)).toEqual({ ...expected, root: "https://shop.example.com" });
  });

  it.each(["home blog", "page-id-0", "page-id-12abc", "archive category category-2024-news", ""])("finds none in %j", (classes) => {
    expect(wpObject(page(classes), url)).toBeNull();
  });
  it("doesn't read a comment, and copes with single quotes and no body", () => {
    expect(wpObject(`<!-- <body class="page-id-1"> --><body class='page-id-2'>`, url)?.id).toBe(2);
    expect(wpObject("plain text", url)).toBeNull();
  });
  it("finds WordPress in a folder, but never on another host", () => {
    const api = (href: string) => `<link rel="https://api.w.org/" href="${href}" />`;
    expect(wpObject(page("page-id-1", api("https://shop.example.com/blog/wp-json/")), url)?.root).toBe("https://shop.example.com/blog");
    expect(wpObject(page("page-id-1", `<script src="https://shop.example.com/wp/wp-includes/js/a.js"></script>${api("https://shop.example.com/wp-json/")}`), url)?.root).toBe("https://shop.example.com/wp");
    expect(wpObject(page("page-id-1", `${api("https://evil.example/wp-json/")}<script src="https://evil.example/x/wp-includes/a.js"></script>`), url)?.root).toBe("https://shop.example.com");
  });
  it("opens the right editor", () => {
    const root = "https://a.test/wp";
    expect(editUrl({ type: "post", id: 12, root })).toBe("https://a.test/wp/wp-admin/post.php?post=12&action=edit");
    expect(editUrl({ type: "term", id: 5, taxonomy: "product_cat", root })).toBe("https://a.test/wp/wp-admin/term.php?taxonomy=product_cat&tag_ID=5");
  });
});

describe("a link to a text on a page", () => {
  it.each([
    ["info@example.com", "#:~:text=info%40example.com"],
    ["a-b, c & d", "#:~:text=a%2Db%2C%20c%20%26%20d"],
    ["  two\n lines ", "#:~:text=two%20lines"],
    ["اتصل بنا", `#:~:text=${encodeURIComponent("اتصل بنا")}`],
  ])("%j", (text, end) => expect(textLink(url, text)).toBe(url + end));
  it("uses the two ends of a long text", () => {
    expect(textLink(url, "one two three four " + "word ".repeat(30) + "six seven eight nine")).toBe(`${url}#:~:text=one%20two%20three%20four,six%20seven%20eight%20nine`);
  });
  it("keeps the anchor of the page, and leaves the page alone without a text", () => {
    expect(textLink(`${url}?a=1#team`, "x")).toBe(`${url}?a=1#team:~:text=x`);
    expect(textLink(url)).toBe(url);
    expect(textLink(url, "  ")).toBe(url);
  });
});

describe("pages in a message", () => {
  const finding = (n: number) => ({ url: `https://a.test/p${n}`, object: { type: "post" as const, id: n, root: "https://a.test" }, found: "info@old.example", expected: "info@new.example", text: "info@old.example" });
  const many = Array.from({ length: 14 }, (_, i) => finding(i + 1));
  const { pages, pagesTotal } = pagesPayload(many) as { pages: typeof many; pagesTotal: number };
  const message = { title: "Wrong <email>", lines: ["Found today"], actions: [], pages: { shown: showPages(pages), more: { count: pagesTotal - pages.length, href: "https://app.test/sites/1/problems/2" } } };

  it("has the first five, what was found, and a link to the rest", () => {
    expect(pages).toHaveLength(5);
    const text = emailText({ to: "", subject: message.title, ...message });
    expect(text).toContain("- /p1: found info@old.example, expected info@new.example\n  Open page: https://a.test/p1#:~:text=info%40old.example\n  Edit in WordPress: https://a.test/wp-admin/post.php?post=1&action=edit");
    expect(text).toContain("and 9 more: https://app.test/sites/1/problems/2");
    expect(text).not.toContain("/p6");
    const html = emailHtml({ to: "", subject: message.title, ...message });
    expect(html).toMatch(/<a href="https:\/\/a\.test\/wp-admin\/post\.php\?post=1&amp;action=edit"[^>]*>Edit in WordPress<\/a>/);
    expect(html).toMatch(/<a href="https:\/\/app\.test\/sites\/1\/problems\/2"[^>]*>and 9 more<\/a>/);
  });
  it("never cuts a Telegram message in the middle of a link", () => {
    const long = showPages(many.map((p) => ({ ...p, url: `${p.url}/${"x".repeat(900)}` })));
    const text = telegramText({ ...message, pages: { shown: long } });
    expect(text.length).toBeLessThan(4000);
    expect(text.split("<a ").length).toBe(text.split("</a>").length);
    expect(text).toContain("&lt;email&gt;");
  });
  it("leaves out what isn't a web address", () => {
    expect(showPages([{ url: "javascript:alert(1)" }, { url: "https://a.test/", found: "x" }])).toEqual([{ name: "Homepage", url: "https://a.test/", open: "https://a.test/", edit: undefined, note: "found x" }]);
    expect(pageName("https://a.test/%D8%A7?x=1")).toBe("/ا?x=1");
    expect(pageName("https://a.test/%FF")).toBe("/%FF");
  });
});
