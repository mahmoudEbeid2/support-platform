import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { sites } from "@/core/sites/schema";
import { collectValues, compareContacts } from "@/modules/monitoring/contact/compare";
import { contactLinks } from "@/modules/monitoring/contact/contact-links";
import { pagesToRead } from "@/modules/monitoring/contact/crawl";
import { countryOf, decodeCfEmail, extractContacts, readAddress, readEmail, readPhone, readSocial, readWhatsapp, sameAddress } from "@/modules/monitoring/contact/extract";
import { NO_VALUES, type ContactKind } from "@/modules/monitoring/contact/kinds";
import { runContacts } from "@/modules/monitoring/contact/run";
import { acceptValue, getContactInfo, ignoreValue, saveContactInfo, stopIgnoring, suggestContactInfo } from "@/modules/monitoring/contact/service";
import { saveSnapshot } from "@/modules/monitoring/problems";
import { addSite } from "./helpers";
import { hourlyWorld } from "./hourly-helpers";

const of = (html: string, kind: ContactKind, country?: "TR" | "EG") => extractContacts(html, country).filter((v) => v.kind === kind).map((v) => v.value);

describe("reading values", () => {
  it("knows a phone however it is written", () => {
    for (const raw of ["0212 555 01 02", "+90 (212) 555-0102", "00902125550102", "٠٢١٢ ٥٥٥ ٠١ ٠٢"]) expect(readPhone(raw, "TR"), raw).toEqual({ key: "+902125550102", value: "+90 212 555 01 02" });
    expect(readPhone("0212 555 01 02")).toBeNull();
    expect(readPhone("12345", "TR")).toBeNull();
    expect([countryOf("shop.com.tr"), countryOf("shop.co.uk"), countryOf("shop.com"), countryOf("shop.co"), countryOf("app.io")]).toEqual(["TR", "GB", undefined, undefined, undefined]);
  });
  it("knows emails, also hidden ones", () => {
    expect(readEmail(" Info@Example.COM.tr ")?.key).toBe("info@example.com.tr");
    expect(readEmail("logo@2x.png")).toBeNull();
    // "a@b.co" with the key 0x10.
    expect(decodeCfEmail(`10${[..."a@b.co"].map((c) => (c.charCodeAt(0) ^ 0x10).toString(16).padStart(2, "0")).join("")}`)).toBe("a@b.co");
    expect(decodeCfEmail("nothex")).toBe("");
  });
  it("knows WhatsApp links and accounts, not share buttons", () => {
    for (const l of ["https://wa.me/905325550102", "https://api.whatsapp.com/send?phone=+90 532 555 01 02&text=hi", "whatsapp://send?phone=905325550102"]) expect(readWhatsapp(l)?.key, l).toBe("+905325550102");
    for (const l of ["https://wa.me/?text=hello", "https://chat.whatsapp.com/abc", "https://example.com/905325550102"]) expect(readWhatsapp(l), l).toBeNull();
    expect(readSocial("https://www.instagram.com/Example/?hl=tr")?.key).toBe("Instagram:example");
    expect(readSocial("https://twitter.com/example")?.key).toBe(readSocial("x.com/Example/")?.key);
    for (const l of ["https://www.facebook.com/sharer/sharer.php?u=x", "https://twitter.com/intent/tweet", "https://www.instagram.com/p/abc", "https://youtube.com/watch?v=1", "https://facebook.com/"]) expect(readSocial(l), l).toBeNull();
  });
  it("knows one address written shorter, and another branch", () => {
    const key = (s: string) => readAddress(s)!.key;
    expect(sameAddress(key("Örnek Cad. No: 12, Kat 3, Şişli, İstanbul, Türkiye"), key("Ornek cad. no 12 Şişli İstanbul"))).toBe(true);
    expect(sameAddress(key("Örnek Cad. No: 12, Şişli, İstanbul"), key("Örnek Cad. No: 48, Şişli, İstanbul"))).toBe(false);
  });
});

describe("reading a page", () => {
  it("finds what visitors see, and what the links do", () => {
    const html = `<head><script>var a="code@example.com"</script></head><body><header><a href="tel:+902125550102">Call us</a></header>
      <p>Write to <span>sales</span>@example.com.tr or</p><div>help@example.com.tr</div><div>0212 555 01 03</div>
      <a href="mailto:Info@example.com.tr?subject=Hi">Mail</a><a href="https://wa.me/905325550102">WhatsApp</a><img src="logo@2x.png">
      <p>Order 2125550199, 20261225, 12.500,00 TL</p><!-- old@example.com --></body>`;
    expect(of(html, "email", "TR").sort()).toEqual(["help@example.com.tr", "info@example.com.tr", "sales@example.com.tr"]);
    expect(of(html, "phone", "TR")).toEqual(["+90 212 555 01 02", "+90 212 555 01 03"]);
    expect(of(html, "whatsapp", "TR")).toEqual(["+90 532 555 01 02"]);
  });
  it("keeps the text as it is written, to scroll to it", () => {
    expect(extractContacts(`<p>هاتف: ٠١٠ ١٢٣٤ ٥٦٧٨</p>`, "EG")).toEqual([{ kind: "phone", key: "+201012345678", value: "+20 10 12345678", text: "٠١٠ ١٢٣٤ ٥٦٧٨" }]);
    expect(extractContacts(`<a href="mailto:info@example.com">Info@Example.com</a>`)[0]).toMatchObject({ value: "info@example.com", text: "Info@Example.com" });
  });
  it("finds addresses in the page and in its data", () => {
    expect(of(`<address>Test Street 5, London<br><a href="tel:+442079460000">+44 20 7946 0000</a></address>`, "address")).toEqual(["Test Street 5, London"]);
    expect(of(`<script type="application/ld+json">{"@graph":[{"@type":"Organization","address":{"@type":"PostalAddress","streetAddress":"Test Street 5","addressLocality":"London"}}]}</script>`, "address")).toEqual(["Test Street 5, London"]);
    expect(of(`<script type="application/ld+json">{broken</script>`, "address")).toEqual([]);
  });
});

describe("comparing", () => {
  const page = (url: string, html: string) => ({ url, found: extractContacts(html, "TR") });
  const data = collectValues(3, [
    page("https://e.com.tr/", "<p>info@e.com.tr, 0212 555 01 02</p><a href='https://instagram.com/e'>I</a>"),
    page("https://e.com.tr/a", "<p>info@e.com, 0212 555 01 02</p><a href='https://instagram.com/partner'>I</a>"),
    page("https://e.com.tr/b", "<p>info@e.com, 0212 555 09 09</p>"),
  ]);
  const values = { ...NO_VALUES, email: ["sales@e.com.tr", "info@e.com.tr"], phone: ["+90 212 555 01 02"] };
  it("finds the wrong ones, with the right one next to them", () => {
    const { summary, findings } = compareContacts(data, { values, ignored: [] });
    expect(summary).toMatchObject({ read: 3, wrongPages: 2, mismatches: [{ value: "info@e.com", expected: "info@e.com.tr", pages: 2 }, { value: "+90 212 555 09 09", expected: "+90 212 555 01 02", pages: 1 }] });
    expect(findings).toEqual([
      { url: "https://e.com.tr/a", found: "info@e.com", expected: "info@e.com.tr", text: "info@e.com" },
      { url: "https://e.com.tr/b", found: "info@e.com, +90 212 555 09 09", expected: "info@e.com.tr, +90 212 555 01 02", text: "info@e.com" },
    ]);
  });
  it("leaves out what is ignored, and what has no right value", () => {
    expect(compareContacts(data, { values, ignored: ["email:info@e.com"] }).summary.mismatches.map((m) => m.value)).toEqual(["+90 212 555 09 09"]);
    expect(compareContacts(data, { values: { ...NO_VALUES, social: ["https://facebook.com/e"] }, ignored: [] }).summary.mismatches).toEqual([]);
    expect(compareContacts(data, { values: { ...NO_VALUES, social: ["https://instagram.com/e"] }, ignored: [] }).summary.mismatches.map((m) => m.value)).toEqual(["https://instagram.com/partner"]);
  });
  it("reads the homepage and the contact pages first, and 500 at most", () => {
    const home = "https://e.com/";
    expect(contactLinks(`<a href="/iletisim#x">İletişim</a><a href="/x">Contact us</a><a href="/y">Else</a><a href="mailto:a@b.co">Contact</a>`, home)).toEqual(["https://e.com/iletisim", "https://e.com/x"]);
    const map = ["https://e.com", "https://e.com/product/a/b", "https://e.com/about", "https://other.com/x", "https://e.com/file.pdf", ...Array.from({ length: 600 }, (_, i) => `https://e.com/product/${i}`)];
    const r = pagesToRead(home, ["https://e.com/iletisim"], map);
    expect(r.urls.slice(0, 3)).toEqual([home, "https://e.com/iletisim", "https://e.com/about"]);
    expect([r.urls.length, r.total]).toEqual([500, 604]);
  });
});

describe("the daily check", () => {
  let w: Awaited<ReturnType<typeof hourlyWorld>>;
  let site: { id: string };
  const url = "https://one.example.com";
  const get = async (u: string) => {
    const r = w.pages[new URL(u).pathname] ?? 404;
    if (typeof r === "function") throw new Error("down");
    const x = typeof r === "number" ? { status: r } : typeof r === "string" ? { body: r } : r;
    return { status: x.status ?? 200, url: u, headers: new Headers({ "content-type": "text/html" }), body: x.body ?? "" };
  };
  const run = () => runContacts({ workspaceId: w.ws.workspace.id, signal: new AbortController().signal }, { get, now: () => w.clock, pauseMs: 0 });
  const info = () => getContactInfo(w.owner, site.id);
  beforeEach(async () => {
    w = await hourlyWorld();
    site = await addSite(w.owner, "one.example.com");
    w.pages = { "/": `<body class="page-id-7">info@example.com.tr</body>`, "/a": `<body class="page-id-8">info@example.com</body>`, "/b": "<p>info@example.com.tr</p>" };
    await db.transaction((tx) => saveSnapshot(tx, { id: site.id, workspaceId: w.ws.workspace.id }, "sitemap", w.clock, { data: { urls: ["/", "/a", "/b"].map((p) => url + p) } }));
  });
  const save = (email: string[]) => saveContactInfo(w.owner, site.id, { ...NO_VALUES, email });

  it("does nothing until someone wrote down what is right", async () => {
    expect(await run()).toEqual({ processed: 0, errors: [] });
    expect(await info()).toMatchObject({ set: false, seen: null });
  });

  it("alerts once with the pages, and it ends when they are right", async () => {
    await save(["info@example.com.tr"]);
    await run();
    const [event] = await w.events();
    expect(event!.payload).toMatchObject({ check: "contact", cause: "1 page shows a different email", pagesTotal: 1, pages: [{ url: `${url}/a`, object: { type: "post", id: 8 }, found: "info@example.com", expected: "info@example.com.tr" }] });
    expect((await info()).seen).toMatchObject({ read: 3, wrongPages: 1 });
    await run();
    expect(await w.alerts()).toEqual(["check_failing:contact"]);
    // Another wrong value is news.
    w.pages["/b"] = "old@example.com";
    await run();
    expect(await w.alerts()).toEqual(["check_failing:contact", "check_failing:contact"]);
    w.pages["/a"] = w.pages["/b"] = "ok";
    await run();
    expect(await w.alerts()).toEqual(["check_failing:contact", "check_failing:contact", "check_recovered:contact"]);
  });

  it("keeps what a page had when it doesn't answer, and says nothing when most don't", async () => {
    await save(["info@example.com.tr"]);
    await run();
    w.pages["/a"] = 500;
    await run();
    expect((await info()).seen!.wrongPages).toBe(1);
    w.pages["/b"] = 500;
    expect((await run()).errors).toHaveLength(1);
    expect(await w.alerts()).toEqual(["check_failing:contact"]);
    w.pages["/a"] = 404;
    w.pages["/b"] = "ok";
    await run();
    expect(await w.alerts()).toEqual(["check_failing:contact", "check_recovered:contact"]);
  });

  it("can ignore a value, count it again, or take it over", async () => {
    await save(["info@example.com.tr"]);
    await run();
    await ignoreValue(w.owner, site.id, "email:info@example.com");
    expect(await info()).toMatchObject({ ignored: [{ value: "info@example.com" }], seen: { wrongPages: 0 }, pagesHref: null });
    await stopIgnoring(w.owner, site.id, "email:info@example.com");
    expect((await info()).seen!.wrongPages).toBe(1);
    await acceptValue(w.owner, site.id, "email:info@example.com", "info@example.com.tr");
    expect(await info()).toMatchObject({ values: { email: ["info@example.com"] }, seen: { wrongPages: 2 } });
    await acceptValue(w.owner, site.id, "email:info@example.com.tr", null);
    expect(await info()).toMatchObject({ values: { email: ["info@example.com", "info@example.com.tr"] }, seen: { wrongPages: 0 } });
    await expect(acceptValue(w.owner, site.id, "email:never@example.com", null)).rejects.toThrow("any more");
  });

  it("only takes real values, from people who may", async () => {
    await expect(save(["not an email"])).rejects.toThrow("doesn't look like an email");
    await expect(saveContactInfo(w.owner, site.id, { ...NO_VALUES, phone: ["0212 555 01 02"] })).rejects.toThrow("country code");
    const designer = (await w.ws.add("designer")).ctx;
    await expect(saveContactInfo(designer, site.id, NO_VALUES)).rejects.toThrow();
    await expect(ignoreValue(designer, site.id, "email:a@b.co")).rejects.toThrow();
  });

  it("suggests from the homepage and the contact page, and saves nothing", async () => {
    await db.update(sites).set({ url: "https://one.example.com.tr" }).where(eq(sites.id, site.id));
    w.pages["/"] = `<a href="/iletisim">İletişim</a> info@example.com.tr`;
    w.pages["/iletisim"] = "info@example.com.tr 0212 555 01 02 <address>Test Cad. No 5, İstanbul</address>";
    expect(await suggestContactInfo(w.owner, site.id, get)).toEqual({ pages: 2, values: { ...NO_VALUES, email: ["info@example.com.tr"], phone: ["+90 212 555 01 02"], address: ["Test Cad. No 5, İstanbul"] } });
    expect((await info()).set).toBe(false);
  });
});
