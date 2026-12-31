import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { pagesPayload, showPages } from "@/core/pages/findings";
import { ProblemPages } from "@/modules/monitoring/ui/problems";

const pages = (n: number) => {
  const all = Array.from({ length: n }, (_, i) => ({ url: `https://example.com/page-${i + 1}`, found: "HTTP 404", object: { type: "post" as const, id: i + 1, root: "https://example.com" } }));
  const p = pagesPayload(all) as { pages: typeof all; pagesTotal: number };
  return { shown: showPages(p.pages), total: p.pagesTotal, href: "/sites/1/problems/2" };
};
const html = (n: number) => renderToStaticMarkup(<ProblemPages pages={pages(n)} first={3} />);

it("the side drawer lists the page that disappeared, with its links", () => {
  const one = html(1);
  for (const part of ["/page-1", "Found HTTP", "Open page", "Edit in WordPress", "wp-admin/post.php?post=1"]) expect(one).toContain(part);
  expect(one).not.toContain("more");
});

it("it shows three and says how many more there are", () => {
  const many = html(9);
  expect(many).toContain("/page-3");
  expect(many).not.toContain("/page-4");
  expect(many).toMatch(/and <span[^>]*>6<\/span> more/);
  expect(many).toContain('href="/sites/1/problems/2"');
});
